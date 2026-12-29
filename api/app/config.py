"""Application settings loaded from environment variables via pydantic-settings."""

from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Typed runtime settings for the FastAPI backend."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "laundromat-booking-analytics"
    app_version: str = "0.1.0"
    app_env: str = "development"
    log_level: str = "INFO"

    # MongoDB (Native PyMongo AsyncMongoClient)
    mongo_uri: str = "mongodb://127.0.0.1:27018/laundromat_db?directConnection=true"
    mongo_db_name: str = "laundromat_db"
    mongo_server_selection_timeout_ms: int = 5000
    mongo_startup_retries: int = 5
    mongo_startup_retry_delay_s: float = 1.0

    # Redis (Ephemeral TTL holds & live cycle countdowns)
    redis_url: str = "redis://127.0.0.1:6380/0"

    # API & Security
    cors_origins: str = "http://localhost:3001,http://127.0.0.1:3001"
    auto_seed_on_startup: bool = True
    hold_ttl_seconds: int = 300
    hold_sweep_interval_seconds: int = 15
    holding_grace_period_minutes: int = 15
    owner_passcode: str = "1234"
    enforce_owner_auth: bool = False
    auth_secret_key: str = "spinflow-dev-change-me-in-production"
    auth_token_ttl_seconds: int = 604800

    # SMTP Email Notifications (disabled by default unless credentials & MAIL_ENABLED=true are provided)
    mail_enabled: bool = False
    mail_mailer: str = "smtp"
    mail_host: str = "smtp.gmail.com"
    mail_port: int = 465
    mail_username: str = ""
    mail_password: str = ""
    mail_encryption: str = "tls"
    mail_from_address: str = ""
    mail_from_name: str = "SpinFlow Smart Laundromat"

    # Live OpenWeatherMap API + Redis Cache
    openweather_api_key: str = ""
    weather_city: str = "Bangkok"
    weather_lat: float = 13.7563
    weather_lon: float = 100.5018
    weather_cache_ttl_seconds: int = 900

    @property
    def cors_origin_list(self) -> list[str]:
        """Split comma-separated CORS_ORIGINS into a clean list."""
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached Settings instance."""
    return Settings()
