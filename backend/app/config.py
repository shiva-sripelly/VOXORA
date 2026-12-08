from pydantic_settings import BaseSettings, SettingsConfigDict

INSECURE_JWT_SECRETS = {
    "",
    "CHANGE_ME_IN_PRODUCTION",
    "0rnKeqPRNFnq63qugXuFoeYzaKoDRTTio9xY8T1ct5h30wcxj5es3qhPvc5j7nvh",
    "secret",
    "dev-secret",
}
MIN_JWT_SECRET_BYTES = 32


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")
    app_env: str = "production"
    auto_create_tables: bool = False
    database_url: str = "sqlite:///./dev.db"
    jwt_secret: str = "CHANGE_ME_IN_PRODUCTION"
    jwt_expire_minutes: int = 60
    jwt_issuer: str = "voxora-api"
    jwt_audience: str = "voxora-clients"
    openai_api_key: str = ""
    openai_model: str = "gpt-4o-mini"
    twilio_account_sid: str = ""
    twilio_auth_token: str = ""
    twilio_from_number: str = ""
    public_base_url: str = ""
    redis_url: str = ""
    trusted_proxies: str = ""
    max_upload_bytes: int = 5_000_000
    rate_limit_per_minute: int = 120
    auth_rate_limit_per_minute: int = 10
    webhook_rate_limit_per_minute: int = 600
    auth_rate_limit_fail_closed: bool = False
    general_rate_limit_fail_open: bool = True
    phone_otp_ttl_seconds: int = 600
    phone_otp_max_attempts: int = 5
    min_retrieval_score: float = 0.15


def validate_security_settings(cfg: Settings | None = None) -> None:
    """Reject missing, default, sample, or short JWT secrets at startup."""
    s = cfg or settings
    secret = (s.jwt_secret or "").strip()
    if secret in INSECURE_JWT_SECRETS or len(secret.encode("utf-8")) < MIN_JWT_SECRET_BYTES:
        raise RuntimeError(
            f"Insecure JWT_SECRET: must be a strong non-default secret of at least {MIN_JWT_SECRET_BYTES} bytes."
        )
    if len(set(secret)) < 6:
        raise RuntimeError("Insecure JWT_SECRET: insufficient character entropy.")
    if s.public_base_url and not s.public_base_url.startswith(("http://", "https://")):
        raise RuntimeError("Invalid PUBLIC_BASE_URL: must start with http:// or https://")


settings = Settings()
