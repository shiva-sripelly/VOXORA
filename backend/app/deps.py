import ipaddress
import logging
import time
import uuid
from collections import OrderedDict, deque

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from .config import settings
from .db import get_db
from .models import Admin, AdminRefreshSession, AuditLog, RefreshSession, Role, User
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
        logger.warning("Redis health check failed: %s", type(exc).__name__)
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


def principal_claims(cred: HTTPAuthorizationCredentials | None, principal: str) -> tuple[int, int, str | None, bool]:
    if not cred:
        raise HTTPException(401, "Not authenticated")
    try:
        claims = decode_token(cred.credentials)
    except Exception:
        raise HTTPException(401, "Invalid token")
    # Legacy numeric subjects are accepted only in the tenant namespace.
    # Migrated user IDs are retired from users and cannot authenticate here.
    kind = claims.get("principal_type", "user")
    if kind != principal:
        raise HTTPException(403, "Invalid authentication context")
    subject = claims["sub"]
    if principal == "admin":
        if not subject.startswith("admin:"):
            raise HTTPException(401, "Invalid token")
        subject = subject.removeprefix("admin:")
    version = claims["tv"]
    sid = claims.get("sid")
    if (not subject.isascii() or not subject.isdecimal() or len(subject) > 10
            or not 0 < int(subject) <= 2147483647 or type(version) is not int or version < 0
            or (sid is not None and (not isinstance(sid, str) or len(sid) != 32))
            or (principal == "admin" and sid is None)):
        raise HTTPException(401, "Invalid token")
    return int(subject), version, sid, "principal_type" not in claims


def check_family(family, owner_id: int | None, principal_id: int, token_version: int) -> None:
    from .services.sessions import now, utc

    if (not family or owner_id != principal_id or family.token_version != token_version
            or family.revoked_at is not None or utc(family.expires_at) <= now()):
        raise HTTPException(401, "Session revoked")


def current_user(cred: HTTPAuthorizationCredentials | None = Depends(bearer), db: Session = Depends(get_db)) -> User:
    user_id, token_version, sid, legacy = principal_claims(cred, "user")
    user = db.get(User, user_id)
    if not user or user.role not in (Role.owner.value, Role.employee.value) or user.token_version != token_version:
        raise HTTPException(401, "Session revoked")
    if legacy and db.scalar(select(Admin.id).where(Admin.legacy_user_id == user_id)) is not None:
        raise HTTPException(401, "Session revoked")
    if sid is not None:
        family = db.get(RefreshSession, sid)
        check_family(family, getattr(family, "user_id", None), user.id, token_version)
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


def get_current_admin(cred: HTTPAuthorizationCredentials | None = Depends(bearer),
                      db: Session = Depends(get_db)) -> Admin:
    admin_id, version, sid, _ = principal_claims(cred, "admin")
    admin = db.get(Admin, admin_id)
    if not admin or not admin.is_active or admin.token_version != version:
        raise HTTPException(401, "Session revoked")
    family = db.get(AdminRefreshSession, sid)
    check_family(family, getattr(family, "admin_id", None), admin.id, version)
    return admin


require_admin = get_current_admin


def audit(db: Session, actor: User | Admin | None, action: str, **detail) -> None:
    if isinstance(actor, Admin):
        db.add(AuditLog(actor_type="admin", admin_id=actor.id, action=action, detail=detail))
    elif isinstance(actor, User):
        db.add(AuditLog(actor_type=actor.role, business_id=actor.business_id, user_id=actor.id,
                        action=action, detail=detail))
    else:
        db.add(AuditLog(actor_type="system", action=action, detail=detail))
