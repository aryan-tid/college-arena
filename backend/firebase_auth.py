"""Firebase Google ID Token verifier for CampusArena."""

from __future__ import annotations

import os
from typing import Any

from google.auth import exceptions as google_exceptions
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token as google_id_token

from backend.config import Settings

try:
    import firebase_admin
    from firebase_admin import auth as fb_auth
    from firebase_admin import credentials as fb_credentials
    from firebase_admin.exceptions import FirebaseError
except ImportError:  # pragma: no cover
    firebase_admin = None
    fb_auth = None
    fb_credentials = None
    FirebaseError = ()


class FirebaseTokenVerifier:
    """Verifies Firebase Auth Google ID tokens using Admin SDK or Google public JWKS certs."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._request = google_requests.Request()
        self._admin_app = None

        if (
            firebase_admin is not None
            and settings.firebase_service_account_path
            and os.path.exists(settings.firebase_service_account_path)
        ):
            try:
                self._admin_app = firebase_admin.get_app("campusarena")
            except ValueError:
                cred = fb_credentials.Certificate(settings.firebase_service_account_path)
                self._admin_app = firebase_admin.initialize_app(cred, name="campusarena")

    def verify(self, raw_id_token: str) -> dict[str, Any]:
        token = (raw_id_token or "").strip()
        if not token:
            raise ValueError("Missing Firebase ID token.")

        try:
            if self._admin_app is not None and fb_auth is not None:
                decoded = fb_auth.verify_id_token(
                    token,
                    app=self._admin_app,
                    check_revoked=True,
                    clock_skew_seconds=10,
                )
            else:
                if not self.settings.firebase_project_id:
                    raise RuntimeError("Firebase authentication is not configured on the server yet.")
                decoded = google_id_token.verify_firebase_token(
                    token,
                    self._request,
                    audience=self.settings.firebase_project_id,
                    clock_skew_in_seconds=10,
                )
        except google_exceptions.TransportError as exc:
            raise RuntimeError("Could not reach Google authentication servers. Please try again.") from exc
        except (google_exceptions.GoogleAuthError, FirebaseError) as exc:
            raise ValueError("Invalid or expired Google sign-in token. Please sign in again.") from exc

        uid = decoded.get("uid") or decoded.get("user_id") or decoded.get("sub")
        if not uid:
            raise ValueError("Invalid Firebase token payload: missing user ID.")

        sign_in_provider = ((decoded.get("firebase") or {}).get("sign_in_provider") or "").strip()
        if sign_in_provider and sign_in_provider != "google.com":
            raise PermissionError("Only Google sign-in is allowed for Firebase authentication.")

        email = (decoded.get("email") or "").strip().lower()
        email_verified = bool(decoded.get("email_verified", False))
        if email and not email_verified:
            raise PermissionError("A verified Google email address is required to sign in.")

        name = (decoded.get("name") or (email.split("@")[0] if email else "Campus Student")).strip()
        raw_picture = (decoded.get("picture") or "").strip()
        picture = raw_picture if raw_picture.lower().startswith("https://") else ""
        return {
            "uid": uid,
            "email": email,
            "name": name,
            "picture": picture,
            "email_verified": email_verified,
        }
