"""Environment-driven settings loader for CampusArena."""

from __future__ import annotations

import os
import secrets
from dataclasses import dataclass
from pathlib import Path
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


def _as_bool(val: str | None, default: bool = False) -> bool:
    if val is None:
        return default
    return val.strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class Settings:
    host: str
    port: int
    db_path: str
    secret: str
    allowed_origins: list[str]
    operator_handle: str
    operator_password: str
    firebase_api_key: str
    firebase_auth_domain: str
    firebase_project_id: str
    firebase_storage_bucket: str
    firebase_messaging_sender_id: str
    firebase_app_id: str
    firebase_measurement_id: str
    firebase_service_account_path: str
    allow_local_auth: bool

    @property
    def firebase_web_config(self) -> dict[str, str] | None:
        if not (self.firebase_api_key and self.firebase_auth_domain and self.firebase_project_id):
            return None
        cfg = {
            "apiKey": self.firebase_api_key,
            "authDomain": self.firebase_auth_domain,
            "projectId": self.firebase_project_id,
        }
        if self.firebase_storage_bucket:
            cfg["storageBucket"] = self.firebase_storage_bucket
        if self.firebase_messaging_sender_id:
            cfg["messagingSenderId"] = self.firebase_messaging_sender_id
        if self.firebase_app_id:
            cfg["appId"] = self.firebase_app_id
        if self.firebase_measurement_id:
            cfg["measurementId"] = self.firebase_measurement_id
        return cfg

    @property
    def firebase_enabled(self) -> bool:
        return self.firebase_web_config is not None


def load_settings() -> Settings:
    db_raw = os.environ.get("CAMPUS_ARENA_DB_PATH", "./campusarena.db")
    db_path = str((BASE_DIR / db_raw).resolve()) if not os.path.isabs(db_raw) else db_raw

    sa_raw = os.environ.get("FIREBASE_SERVICE_ACCOUNT_PATH", "").strip()
    sa_path = str((BASE_DIR / sa_raw).resolve()) if (sa_raw and not os.path.isabs(sa_raw)) else sa_raw

    secret = os.environ.get("CAMPUS_ARENA_SECRET", "").strip()
    if not secret or secret == "change-this-to-a-long-random-hex-secret":
        secret = secrets.token_hex(32)

    origins_raw = os.environ.get(
        "CAMPUS_ARENA_ALLOWED_ORIGINS",
        "https://adityalabs.online,http://localhost:8000,http://127.0.0.1:8000",
    )
    allowed_origins = [o.strip() for o in origins_raw.split(",") if o.strip()]

    return Settings(
        host=os.environ.get("CAMPUS_ARENA_HOST", "0.0.0.0"),
        port=int(os.environ.get("CAMPUS_ARENA_PORT", "8000")),
        db_path=db_path,
        secret=secret,
        allowed_origins=allowed_origins,
        operator_handle=os.environ.get("CAMPUS_ARENA_OPERATOR_HANDLE", "operator").strip(),
        operator_password=os.environ.get("CAMPUS_ARENA_OPERATOR_PASSWORD", "ChangeMeNow#2026"),
        firebase_api_key=os.environ.get("FIREBASE_API_KEY", "").strip(),
        firebase_auth_domain=os.environ.get("FIREBASE_AUTH_DOMAIN", "").strip(),
        firebase_project_id=os.environ.get("FIREBASE_PROJECT_ID", "").strip(),
        firebase_storage_bucket=os.environ.get("FIREBASE_STORAGE_BUCKET", "").strip(),
        firebase_messaging_sender_id=os.environ.get("FIREBASE_MESSAGING_SENDER_ID", "").strip(),
        firebase_app_id=os.environ.get("FIREBASE_APP_ID", "").strip(),
        firebase_measurement_id=os.environ.get("FIREBASE_MEASUREMENT_ID", "").strip(),
        firebase_service_account_path=sa_path,
        allow_local_auth=_as_bool(os.environ.get("ALLOW_LOCAL_AUTH"), default=True),
    )
