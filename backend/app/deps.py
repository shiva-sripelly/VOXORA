import ipaddress
import logging
import time
import uuid
from collections import OrderedDict, deque

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import text
from sqlalchemy.orm import Session

from .config import settings
from .db import get_db
from .models import AuditLog, Role, User
from .security import decode_token

try:
    import redis  # type: ignore
except ImportError:  # pragma: no cover - optional in minimal test env
    redis = None

logger = logging.getLogger("voxora.deps")

bearer = HTTPBearer(auto_error=False)

_SLIDING_WINDOW_LUA = """
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
local count = redis.call('ZCARD', key)
if count >= limit then
    return 0
end
redis.call('ZADD', key, now, member)
redis.call('EXPIRE', key, math.ceil(window) + 1)
return 1
"""


class BoundedLocalLimiter:
    """Bounded LRU sliding-window fallback used when Redis is unavailable."""

    def __init__(self, max_keys: int = 10_000):
        self.max_keys = max_keys
        self._hits: OrderedDict[str, deque[float]] = OrderedDict()

    def allow(self, key: str, limit: int, window_s: float = 60.0) -> bool:
        now = time.monotonic()
        q = self._hits.get(key)
        if q is None:
            if len(self._hits) >= self.max_keys:
                self._hits.popitem(last=False)
            q = deque()
            self._hits[key] = q
        else:
            self._hits.move_to_end(key)
        while q and now - q[0] > window_s:
            q.popleft()
        if len(q) >= limit:
            return False
        q.append(now)
        return True

    def clear(self) -> None:
        self._hits.clear()


_local_limiter = BoundedLocalLimiter()
_redis_client = None
_redis_url_cached: str | None = None


def get_redis_client():
    global _redis_client, _redis_url_cached
    url = (settings.redis_url or "").strip()
    if not url or redis is None:
        return None
    if _redis_client is None or _redis_url_cached != url:
        _redis_client = redis.Redis.from_url(
            url,
            decode_responses=True,
            socket_connect_timeout=1.0,
            socket_timeout=1.0,
        )
        _redis_url_cached = url
    return _redis_client


def check_redis_health() -> str:
    if not (settings.redis_url or "").strip():
        return "not_configured"
    if redis is None:
        return "driver_missing"
    try:
        client = get_redis_client()
        if client and client.ping():
            return "ok"
    except Exception as exc:
        logger.warning("Redis health check failed: %s", exc)
    return "unavailable"


def _trusted_networks() -> list[ipaddress.IPv4Network | ipaddress.IPv6Network]:
    nets = []
    for raw in (settings.trusted_proxies or "").split(","):
        item = raw.strip()
        if not item:
            continue
        try:
            nets.append(ipaddress.ip_network(item, strict=False))
        except ValueError:
            logger.warning("Ignoring invalid trusted proxy entry: %s", item)
    return nets


def _is_trusted(ip_str: str, nets: list) -> bool:
    try:
        addr = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    return any(addr in net for net in nets)


def client_ip(request: Request) -> str:
    """Resolve client IP, honoring X-Forwarded-For only when peer is a trusted proxy."""
    peer = request.client.host if request.client else "anon"
    nets = _trusted_networks()
    if not nets or not _is_trusted(peer, nets):
        return peer
    xff = request.headers.get("X-Forwarded-For", "")
    if not xff:
        return peer
    hops = [h.strip() for h in xff.split(",") if h.strip()]
    for hop in reversed(hops):
        try:
            ipaddress.ip_address(hop)
        except ValueError:
            return peer
        if not _is_trusted(hop, nets):
            return hop
    return hops[0] if hops else peer


def _redis_allow(key: str, limit: int, window_s: float = 60.0) -> bool | None:
    """Return True/False from Redis sliding window, or None if Redis is unavailable."""
    client = get_redis_client()
    if client is None:
        return None
    now = time.time()
    member = f"{now}:{uuid.uuid4().hex}"
    try:
        allowed = client.eval(_SLIDING_WINDOW_LUA, 1, key, now, window_s, limit, member)
        return bool(int(allowed))
    except Exception as exc:
        logger.warning("Redis rate limiter unavailable (%s): %s", key, exc)
        return None


def check_rate_limit(bucket: str, identifier: str, limit: int, outage_policy: str) -> None:
    """Enforce Redis rate limit with explicit per-tier outage policy.

    outage_policy:
      - 'fail_closed': raise 503 when Redis is unavailable
      - 'local_strict': enforce bounded in-memory sliding window when Redis is unavailable
      - 'fail_open': allow request with warning log when Redis is unavailable
    """
    if limit <= 0:
        return
    redis_key = f"rl:{bucket}:{identifier}"
    allowed = _redis_allow(redis_key, limit, 60.0)
    if allowed is None:
        if outage_policy == "fail_closed":
            raise HTTPException(503, "Rate limiting service unavailable")
        if outage_policy == "local_strict":
            if not _local_limiter.allow(f"{bucket}:{identifier}", limit, 60.0):
                raise HTTPException(429, "Rate limit exceeded")
            return
        if outage_policy == "fail_open":
            return
        raise HTTPException(503, "Rate limiting service unavailable")
    if not allowed:
        raise HTTPException(429, "Rate limit exceeded")


def rate_limit(request: Request) -> None:
    policy = "fail_open" if settings.general_rate_limit_fail_open else "local_strict"
    check_rate_limit("api", client_ip(request), settings.rate_limit_per_minute, policy)


def rate_limit_auth(request: Request) -> None:
    policy = "fail_closed" if settings.auth_rate_limit_fail_closed else "local_strict"
    check_rate_limit("auth_ip", client_ip(request), settings.auth_rate_limit_per_minute, policy)


def rate_limit_webhook(request: Request, key_suffix: str) -> None:
    check_rate_limit("webhook", key_suffix, settings.webhook_rate_limit_per_minute, "fail_open")


def current_user(cred: HTTPAuthorizationCredentials | None = Depends(bearer), db: Session = Depends(get_db)) -> User:
    if not cred:
        raise HTTPException(401, "Not authenticated")
    try:
        claims = decode_token(cred.credentials)
        sub_raw = claims.get("sub")
        tv_raw = claims.get("tv")
        if isinstance(sub_raw, bool) or isinstance(tv_raw, bool):
            raise ValueError("Invalid claim type")
        user_id = int(sub_raw)
        token_version = int(tv_raw)
        if user_id <= 0 or token_version < 0:
            raise ValueError("Invalid claim range")
    except Exception:
        raise HTTPException(401, "Invalid token")
    user = db.get(User, user_id)
    if not user or user.token_version != token_version:
        raise HTTPException(401, "Session revoked")
    sid = claims.get("sid")
    if sid is not None:
        from .models import RefreshSession
        from .services.sessions import now, utc
        family = db.get(RefreshSession, sid) if isinstance(sid, str) and len(sid) == 32 else None
        if (not family or family.user_id != user.id or family.token_version != token_version
                or family.revoked_at is not None or utc(family.expires_at) <= now()):
            raise HTTPException(401, "Session revoked")
    return user


def tenant_user(user: User = Depends(current_user)) -> User:
    if user.business_id is None:
        raise HTTPException(403, "No business associated with account")
    return user


def require_roles(*roles: Role):
    def dep(user: User = Depends(tenant_user)) -> User:
        if user.role not in [r.value for r in roles]:
            raise HTTPException(403, "Insufficient role")
        return user
    return dep


def require_admin(user: User = Depends(current_user)) -> User:
    if user.role != Role.admin.value:
        raise HTTPException(403, "Admin only")
    return user


def audit(db: Session, user: User | None, action: str, **detail) -> None:
    db.add(AuditLog(business_id=getattr(user, "business_id", None), user_id=getattr(user, "id", None), action=action, detail=detail))
