from hashlib import sha256
from urllib.parse import urlsplit

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


INSECURE_JWT_SECRETS = {
    "",
    "CHANGE_ME_IN_PRODUCTION",
    "secret",
    "dev-secret",
}

MIN_JWT_SECRET_BYTES = 32
# Reject the signing value published in the security regression fixture.
PUBLISHED_JWT_SECRET_DIGEST = "9f186e5ee5679f9b17b52638e50da64b037874d7f4caaf90ec695bf87e88f96d"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        extra="ignore",
    )

    # ==========================================
    # APPLICATION CONFIGURATION
    # ==========================================

    app_env: str = "production"
    auto_create_tables: bool = False

    # ==========================================
    # DATABASE CONFIGURATION
    # ==========================================

    database_url: str = "sqlite:///./dev.db"

    # ==========================================
    # JWT AUTHENTICATION
    # ==========================================

    jwt_secret: str = "CHANGE_ME_IN_PRODUCTION"
    jwt_expire_minutes: int = 60
    jwt_issuer: str = "voxora-api"
    jwt_audience: str = "voxora-clients"
    admin_email: str = ""
    admin_password: SecretStr = SecretStr("")

    # ==========================================
    # GOOGLE GEMINI
    # ==========================================

    gemini_api_key: str = ""
    gemini_model: str = "gemini-2.5-flash"

    # ==========================================
    # OPENAI CONFIGURATION
    # ==========================================

    openai_api_key: str = ""
    openai_model: str = "gpt-4o-mini"

    # ==========================================
    # LLM CONFIGURATION
    # ==========================================

    llm_provider: str = "gemini"
    llm_model: str = ""
    llm_api_key: str = ""
    llm_base_url: str = ""
    llm_temperature: float = 0.2
    llm_max_output_tokens: int = 1024
    llm_timeout_seconds: float = 15.0
    llm_max_retries: int = 2
    llm_max_history_turns: int = 12
    llm_fallback_to_rules: bool = False

    # ==========================================
    # TWILIO CONFIGURATION
    # ==========================================

    twilio_account_sid: str = ""
    twilio_auth_token: str = ""
    twilio_from_number: str = ""
    public_base_url: str = ""

    # ==========================================
    # REDIS AND NETWORK CONFIGURATION
    # ==========================================

    redis_url: str = ""
    trusted_proxies: str = ""

    # ==========================================
    # FILE UPLOAD CONFIGURATION
    # ==========================================

    max_upload_bytes: int = 5_000_000

    # ==========================================
    # RATE LIMITING
    # ==========================================

    rate_limit_per_minute: int = 120
    auth_rate_limit_per_minute: int = 10
    webhook_rate_limit_per_minute: int = 600

    auth_rate_limit_fail_closed: bool = False
    general_rate_limit_fail_open: bool = True

    # ==========================================
    # PHONE OTP VERIFICATION
    # ==========================================

    phone_otp_ttl_seconds: int = 600
    phone_otp_max_attempts: int = 5

    # ==========================================
    # KNOWLEDGE BASE AND SEMANTIC RAG
    # ==========================================

    min_retrieval_score: float = 0.15
    knowledge_retrieval_mode: str = "lexical"

    embedding_provider: str = "gemini"
    embedding_model: str = "gemini-embedding-001"
    embedding_dimensions: int = 768
    embedding_api_key: str = ""
    embedding_timeout_seconds: float = 15.0
    embedding_max_retries: int = 2
    embedding_batch_size: int = 32

    semantic_result_limit: int = 3
    semantic_min_score: float = 0.55

    # ==========================================
    # LIVEKIT CONFIGURATION
    # ==========================================

    livekit_url: str = ""
    livekit_api_key: str = ""
    livekit_api_secret: str = ""

    # ==========================================
    # VOICE WORKER CONFIGURATION
    # ==========================================

    voice_worker_secret: str = ""
    voice_session_seconds: int = 300

    # ==========================================
    # SIP TELEPHONE CONFIGURATION
    # ==========================================

    voice_sip_host: str = ""
    voice_sip_username: str = ""
    voice_sip_password: str = ""

    voice_inbound_numbers: dict[str, int] = {}

    # ==========================================
    # PERSISTENT SESSION CONFIGURATION
    # ==========================================

    session_public_origin: str = ""
    session_access_minutes: int = 10
    session_lifetime_days: int = 14
    session_rotation_grace_seconds: int = 12

    # ==========================================
    # HUMAN HANDOFF CONFIGURATION
    # ==========================================

    handoff_trunk_id: str = ""
    handoff_destinations: dict[str, list[str]] = {}
    handoff_allowed_prefixes: list[str] = []

    handoff_ring_seconds: int = 20
    handoff_hourly_limit: int = 6

    # ==========================================
    # CALL METADATA RETENTION
    # ==========================================

    call_metadata_retention_days: int = 365


# ==========================================
# SECURITY AND CONFIGURATION VALIDATION
# ==========================================


def validate_security_settings(
    cfg: Settings | None = None,
) -> None:
    """Reject insecure or invalid configuration at startup."""

    s = cfg or settings

    # JWT secret validation
    secret = (s.jwt_secret or "").strip()

    if (
        secret in INSECURE_JWT_SECRETS
        or len(secret.encode("utf-8")) < MIN_JWT_SECRET_BYTES
        or sha256(secret.encode("utf-8")).hexdigest() == PUBLISHED_JWT_SECRET_DIGEST
    ):
        raise RuntimeError(
            f"Insecure JWT_SECRET: must be a strong "
            f"non-default secret of at least "
            f"{MIN_JWT_SECRET_BYTES} bytes."
        )

    if len(set(secret)) < 6:
        raise RuntimeError(
            "Insecure JWT_SECRET: insufficient character entropy."
        )

    # Voice worker secret separation
    if (
        s.voice_worker_secret
        and s.voice_worker_secret.strip() == secret
    ):
        raise RuntimeError(
            "VOICE_WORKER_SECRET must not match JWT_SECRET."
        )

    if not (60 <= s.phone_otp_ttl_seconds <= 1800 and 1 <= s.phone_otp_max_attempts <= 10):
        raise RuntimeError("Invalid phone verification lifetime or attempt count")
    if s.app_env == "production":
        for url in (s.public_base_url, s.llm_base_url):
            if url:
                parsed = urlsplit(url)
                if (parsed.scheme != "https" or not parsed.hostname or parsed.username
                        or parsed.password or parsed.query or parsed.fragment):
                    raise RuntimeError("Production provider and webhook URLs require HTTPS without credentials")

    # Public webhook URL validation
    if s.public_base_url and not s.public_base_url.startswith(
        ("http://", "https://")
    ):
        raise RuntimeError(
            "Invalid PUBLIC_BASE_URL: must start with "
            "http:// or https://"
        )

    # Browser session and retention validation
    if not (
        1 <= s.session_access_minutes <= 15
        and 1 <= s.session_lifetime_days <= 90
        and 2 <= s.session_rotation_grace_seconds <= 30
        and 1 <= s.call_metadata_retention_days <= 3650
    ):
        raise RuntimeError(
            "Invalid browser session or call retention setting"
        )

    # Public session origin validation
    if s.session_public_origin:
        origin = urlsplit(
            s.session_public_origin.rstrip("/")
        )

        allowed_schemes = (
            {"https", "http"}
            if s.app_env == "development"
            else {"https"}
        )

        if (
            not origin.hostname
            or origin.username
            or origin.password
            or origin.path
            or origin.query
            or origin.fragment
            or origin.scheme not in allowed_schemes
        ):
            raise RuntimeError(
                "SESSION_PUBLIC_ORIGIN must be a public origin"
            )

    # LLM provider validation
    if s.llm_provider.lower() not in {
        "gemini",
        "openai",
        "anthropic",
    }:
        raise RuntimeError(
            "Invalid LLM_PROVIDER: must be "
            "'gemini', 'openai', or 'anthropic'"
        )

    # LLM temperature validation
    if not 0.0 <= s.llm_temperature <= 2.0:
        raise RuntimeError(
            "Invalid LLM_TEMPERATURE: must be between 0.0 and 2.0"
        )

    # LLM output token validation
    if not 1 <= s.llm_max_output_tokens <= 8192:
        raise RuntimeError(
            "Invalid LLM_MAX_OUTPUT_TOKENS: "
            "must be between 1 and 8192"
        )

    # LLM timeout validation
    if s.llm_timeout_seconds <= 0:
        raise RuntimeError(
            "Invalid LLM_TIMEOUT_SECONDS: must be greater than 0"
        )

    # LLM retry validation
    if not 0 <= s.llm_max_retries <= 5:
        raise RuntimeError(
            "Invalid LLM_MAX_RETRIES: must be between 0 and 5"
        )

    # Knowledge retrieval mode validation
    if s.knowledge_retrieval_mode not in {
        "lexical",
        "semantic",
    }:
        raise RuntimeError(
            "KNOWLEDGE_RETRIEVAL_MODE must be "
            "'lexical' or 'semantic'"
        )

    # Semantic embedding validation
    if s.knowledge_retrieval_mode == "semantic":
        from .services.embeddings import embedding_profile

        embedding_profile(s)

        if not (
            1 <= s.embedding_batch_size <= 100
            and 0 <= s.embedding_max_retries <= 5
        ):
            raise RuntimeError(
                "Invalid embedding batch size or retry count"
            )

        if not 0 < s.embedding_timeout_seconds <= 120:
            raise RuntimeError(
                "Invalid embedding timeout"
            )

        if not (
            1 <= s.semantic_result_limit <= 20
            and 0 <= s.semantic_min_score <= 1
        ):
            raise RuntimeError(
                "Invalid semantic result limit or similarity threshold"
            )


# ==========================================
# INITIALIZE APPLICATION SETTINGS
# ==========================================

settings = Settings()

