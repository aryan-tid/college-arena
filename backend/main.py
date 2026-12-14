"""FastAPI application entrypoint for CampusArena."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import sqlite3
import threading
import time
from collections import deque
from contextlib import asynccontextmanager
from typing import Any, Callable

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.gzip import GZipMiddleware

from backend.config import BASE_DIR, Settings, load_settings
from backend.firebase_auth import FirebaseTokenVerifier
from backend.store import SUPPORTED_SPORTS, CampusArenaStore, utc_now

logger = logging.getLogger("campusarena")
FRONTEND_DIR = BASE_DIR / "frontend"

MAX_SSE_TOTAL = 500
MAX_SSE_PER_IP = 100


class SlidingWindowRateLimiter:
    """Thread-safe sliding-window rate limiter keyed by (bucket, client_key)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._hits: dict[str, deque[float]] = {}

    def check_and_record(self, key: str, max_hits: int, window_seconds: int) -> None:
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            if len(self._hits) > 2000:
                stale = [k for k, q in self._hits.items() if not q or q[-1] <= cutoff]
                for k in stale:
                    del self._hits[k]
            dq = self._hits.get(key)
            if dq is None:
                dq = deque()
                self._hits[key] = dq
            while dq and dq[0] <= cutoff:
                dq.popleft()
            if len(dq) >= max_hits:
                retry_after = max(1, int(dq[0] + window_seconds - now) + 1)
                raise HTTPException(
                    status_code=429,
                    detail="Too many attempts. Please wait a moment and try again.",
                    headers={"Retry-After": str(retry_after)},
                )
            dq.append(now)

    def reset(self, key: str) -> None:
        with self._lock:
            self._hits.pop(key, None)


class FirebaseLoginBody(BaseModel):
    id_token: str = Field(min_length=10, max_length=8192)


class PreferencesBody(BaseModel):
    favorite_sport: str = Field(min_length=1, max_length=32)
    house: str | None = Field(default=None, max_length=60)
    display_name: str | None = Field(default=None, max_length=60)


class PredictionBody(BaseModel):
    market_id: str = Field(min_length=1, max_length=64)
    side: str = Field(min_length=1, max_length=48)
    stake: float = Field(gt=0, le=1_000_000)


class MatchCreateBody(BaseModel):
    sport: str = Field(min_length=1, max_length=32)
    title: str = Field(min_length=1, max_length=120)
    team_a: str = Field(min_length=1, max_length=60)
    team_b: str = Field(min_length=1, max_length=60)
    status: str = Field(default="UPCOMING", max_length=20)
    venue: str = Field(default="", max_length=80)
    scheduled_at: str = Field(default="", max_length=64)


class MatchUpdateBody(BaseModel):
    sport: str | None = Field(default=None, max_length=32)
    title: str | None = Field(default=None, max_length=120)
    team_a: str | None = Field(default=None, max_length=60)
    team_b: str | None = Field(default=None, max_length=60)
    status: str | None = Field(default=None, max_length=20)
    venue: str | None = Field(default=None, max_length=80)
    scheduled_at: str | None = Field(default=None, max_length=64)


class MarketCreateBody(BaseModel):
    sport: str = Field(min_length=1, max_length=32)
    question: str = Field(min_length=1, max_length=240)
    match_id: str | None = Field(default=None, max_length=64)
    context_note: str = Field(default="", max_length=300)
    options: list[str] | None = Field(default=None, max_length=8)


class MarketEditBody(BaseModel):
    question: str = Field(min_length=1, max_length=240)
    context_note: str = Field(default="", max_length=300)
    options: list[str] | None = Field(default=None, max_length=8)


class SettleBody(BaseModel):
    outcome: str = Field(min_length=1, max_length=64)
    note: str = Field(default="", max_length=240)


class ReverseBody(BaseModel):
    reopen: bool = False
    reason: str = Field(default="", max_length=240)


class AdjustBalanceBody(BaseModel):
    delta: float = Field(ge=-1_000_000, le=1_000_000)
    reason: str = Field(min_length=1, max_length=240)


class TestUserStatusBody(BaseModel):
    is_test_user: bool


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _raise_http(exc: Exception) -> None:
    if isinstance(exc, HTTPException):
        raise exc
    if isinstance(exc, PermissionError):
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    if isinstance(exc, KeyError):
        raise HTTPException(status_code=404, detail=str(exc).strip("'")) from exc
    if isinstance(exc, ValueError):
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if isinstance(exc, RuntimeError):
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    logger.exception("Unhandled server exception")
    raise HTTPException(status_code=500, detail="Internal server error.") from exc


def create_app(
    settings: Settings | None = None,
    db_path: str | None = None,
    seed_demo: bool | None = None,
    token_verifier: Callable[[str], dict[str, Any]] | None = None,
) -> FastAPI:
    cfg = settings or load_settings()
    should_seed = cfg.seed_demo if seed_demo is None else seed_demo
    store = CampusArenaStore(cfg, db_path=db_path, seed_demo=should_seed)
    verifier = token_verifier or FirebaseTokenVerifier(cfg).verify
    rate_limiter = SlidingWindowRateLimiter()
    sse_lock = threading.Lock()
    sse_ip_counts: dict[str, int] = {}
    sse_total = 0

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        async def _schedule_sync_loop():
            while True:
                try:
                    await asyncio.sleep(10)
                    store.sync_due_matches()
                except asyncio.CancelledError:
                    break
                except Exception:
                    logger.exception("Error in match schedule sync loop")

        task = asyncio.create_task(_schedule_sync_loop())
        try:
            yield
        finally:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass

    app = FastAPI(
        title="GMC Hingoli Sports API",
        version="2.0.0",
        docs_url="/api/docs" if cfg.expose_docs else None,
        redoc_url=None,
        lifespan=lifespan,
    )
    app.state.settings = cfg
    app.state.store = store

    def _compute_asset_version() -> str:
        digest = hashlib.sha256()
        for name in ("index.html", "admin.html", "styles.css", "app.js", "admin.js"):
            fpath = FRONTEND_DIR / name
            if fpath.exists():
                digest.update(name.encode("utf-8"))
                digest.update(fpath.read_bytes())
        return digest.hexdigest()[:12]

    asset_version = _compute_asset_version()

    def _render_html_entry(filename: str) -> str:
        raw = (FRONTEND_DIR / filename).read_text(encoding="utf-8")
        meta_tag = f'  <meta name="app-version" content="{asset_version}" />\n</head>'
        html = raw.replace("</head>", meta_tag, 1)
        html = html.replace('href="/static/styles.css"', f'href="/static/styles.css?v={asset_version}"')
        html = html.replace('src="/static/app.js"', f'src="/static/app.js?v={asset_version}"')
        html = html.replace('src="/static/admin.js"', f'src="/static/admin.js?v={asset_version}"')
        return html

    cached_index_html = _render_html_entry("index.html") if (FRONTEND_DIR / "index.html").exists() else ""
    cached_admin_html = _render_html_entry("admin.html") if (FRONTEND_DIR / "admin.html").exists() else ""

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.allowed_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
    )
    app.add_middleware(GZipMiddleware, minimum_size=500, compresslevel=6)

    @app.middleware("http")
    async def add_security_headers(request: Request, call_next):
        response = await call_next(request)
        path = request.url.path
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault(
            "Referrer-Policy",
            "no-referrer" if path.startswith(("/admin", "/api/admin")) else "strict-origin-when-cross-origin",
        )
        response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        if path.startswith("/static/"):
            if request.query_params.get("v") == asset_version:
                response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
            else:
                response.headers.setdefault("Cache-Control", "no-cache")
        if not path.startswith("/api/docs"):
            response.headers.setdefault(
                "Content-Security-Policy",
                "default-src 'self'; "
                "script-src 'self' https://www.gstatic.com https://apis.google.com; "
                "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
                "font-src 'self' https://fonts.gstatic.com; "
                "img-src 'self' https: data:; "
                "connect-src 'self' https://*.googleapis.com https://securetoken.googleapis.com https://identitytoolkit.googleapis.com https://*.firebaseapp.com https://*.web.app; "
                "frame-src https://*.firebaseapp.com https://*.web.app https://accounts.google.com; "
                "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
            )
        return response

    if FRONTEND_DIR.exists():
        app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")

    def get_optional_auth(
        authorization: str | None = Header(default=None),
    ) -> tuple[str, str] | None:
        raw = ""
        if authorization:
            scheme, _, token_part = authorization.partition(" ")
            if scheme.lower() == "bearer":
                raw = token_part.strip()
        if not raw:
            return None
        try:
            return store.verify_token(raw)
        except sqlite3.Error as exc:
            logger.exception("Database error during token verification")
            raise HTTPException(status_code=503, detail="Database temporarily unavailable.") from exc

    def require_auth(auth: tuple[str, str] | None = Depends(get_optional_auth)) -> tuple[str, str]:
        if not auth:
            raise HTTPException(status_code=401, detail="Authentication required.")
        return auth

    def require_operator(auth: tuple[str, str] = Depends(require_auth)) -> tuple[str, str]:
        uid, role = auth
        if role != "operator":
            raise HTTPException(status_code=403, detail="Operator privileges required.")
        return uid, role

    # ---------- Page Routes ----------

    @app.get("/", include_in_schema=False)
    def serve_public_home() -> HTMLResponse:
        return HTMLResponse(cached_index_html, headers={"Cache-Control": "no-store"})

    @app.get("/admin", include_in_schema=False)
    @app.get("/admin/", include_in_schema=False)
    def serve_admin_portal() -> HTMLResponse:
        return HTMLResponse(cached_admin_html, headers={"Cache-Control": "no-store"})

    @app.get("/favicon.ico", include_in_schema=False)
    def serve_favicon() -> Response:
        svg = (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">'
            '<rect width="32" height="32" rx="8" fill="#184e38"/>'
            '<path d="M10 9H8.5a2.5 2.5 0 0 0 0 5H10m12-5h1.5a2.5 2.5 0 0 1 0 5H22M9 24h14M13.5 18.5V21c0 .6-.5 1-1 1.3-.9.4-1.5 1.1-1.5 1.7m7.5-5.5V21c0 .6.5 1 1 1.3.9.4 1.5 1.1 1.5 1.7M22 8H10v6a6 6 0 0 0 12 0V8Z" '
            'fill="none" stroke="#fffdf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'
            "</svg>"
        )
        return Response(svg, media_type="image/svg+xml", headers={"Cache-Control": "public, max-age=86400"})

    @app.exception_handler(StarletteHTTPException)
    async def handle_http_exception(request: Request, exc: StarletteHTTPException):
        accept = (request.headers.get("accept") or "").lower()
        if exc.status_code == 404 and not request.url.path.startswith("/api/") and "text/html" in accept:
            html_404 = (
                '<!DOCTYPE html><html lang="en" data-theme="paper"><head>'
                '<meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" />'
                "<title>Page Not Found — GMC Hingoli Sports</title>"
                f'<link rel="stylesheet" href="/static/styles.css?v={asset_version}" />'
                "</head><body><div class=\"app-shell\" style=\"padding-top:48px\">"
                '<div class="empty-state" style="max-width:460px;margin:0 auto">'
                '<h1 class="display" style="margin:0 0 8px">Page not found</h1>'
                '<p style="margin:0 0 16px">The page you requested does not exist on GMC Hingoli Sports.</p>'
                '<a class="btn btn-primary" href="/">Back to Home</a>'
                "</div></div></body></html>"
            )
            return HTMLResponse(html_404, status_code=404)
        return JSONResponse({"detail": exc.detail}, status_code=exc.status_code, headers=exc.headers)

    # ---------- Public Config & State ----------

    @app.get("/api/health")
    def health() -> dict[str, Any]:
        return {"status": "ok", "service": "GMC Hingoli Sports", "app_version": asset_version, "time": utc_now()}

    @app.get("/api/public-config")
    def public_config() -> dict[str, Any]:
        return {
            "firebase_enabled": cfg.firebase_enabled,
            "firebase_config": cfg.firebase_web_config,
            "allow_local_auth": False,
            "sports": SUPPORTED_SPORTS,
            "app_version": asset_version,
        }

    @app.get("/api/state")
    def get_state(auth: tuple[str, str] | None = Depends(get_optional_auth)) -> dict[str, Any]:
        uid = auth[0] if auth else None
        snap = store.get_state_snapshot(current_user_id=uid, include_operator=False)
        snap["app_version"] = asset_version
        return snap

    @app.get("/api/events")
    async def sse_events(request: Request) -> StreamingResponse:
        nonlocal sse_total
        ip = _client_ip(request)
        with sse_lock:
            cur_ip = sse_ip_counts.get(ip, 0)
            if sse_total >= MAX_SSE_TOTAL or cur_ip >= MAX_SSE_PER_IP:
                raise HTTPException(status_code=429, detail="Too many live stream connections.")
            sse_total += 1
            sse_ip_counts[ip] = cur_ip + 1

        loop = asyncio.get_running_loop()
        q = store.broadcaster.subscribe(loop)

        async def event_stream():
            nonlocal sse_total
            try:
                yield f'event: connected\ndata: {json.dumps({"ok": True, "app_version": asset_version})}\n\n'
                while True:
                    if await request.is_disconnected():
                        break
                    try:
                        msg = await asyncio.wait_for(q.get(), timeout=20.0)
                        yield msg
                    except asyncio.TimeoutError:
                        yield ": keepalive\n\n"
            finally:
                store.broadcaster.unsubscribe(q)
                with sse_lock:
                    sse_total = max(0, sse_total - 1)
                    remaining = sse_ip_counts.get(ip, 1) - 1
                    if remaining <= 0:
                        sse_ip_counts.pop(ip, None)
                    else:
                        sse_ip_counts[ip] = remaining

        return StreamingResponse(
            event_stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "Connection": "keep-alive"},
        )

    # ---------- Student Authentication ----------

    @app.post("/api/auth/firebase")
    def auth_firebase(body: FirebaseLoginBody, request: Request) -> dict[str, Any]:
        ip = _client_ip(request)
        rate_limiter.check_and_record(f"fb:{ip}", max_hits=30, window_seconds=60)
        try:
            claims = verifier(body.id_token)
            return store.upsert_firebase_google_user(
                firebase_uid=claims["uid"],
                email=claims["email"],
                display_name=claims["name"],
                avatar_url=claims.get("picture", ""),
                email_verified=bool(claims.get("email_verified", False)),
            )
        except Exception as exc:
            _raise_http(exc)

    @app.post("/api/auth/logout")
    def logout_student(auth: tuple[str, str] = Depends(require_auth)) -> dict[str, Any]:
        try:
            store.revoke_user_tokens(auth[0])
            return {"ok": True}
        except Exception as exc:
            _raise_http(exc)

    @app.patch("/api/me/preferences")
    def update_preferences(body: PreferencesBody, auth: tuple[str, str] = Depends(require_auth)) -> dict[str, Any]:
        try:
            user = store.update_preferences(
                auth[0],
                favorite_sport=body.favorite_sport,
                house=body.house,
                display_name=body.display_name,
            )
            return {"user": user}
        except Exception as exc:
            _raise_http(exc)

    # ---------- Predictions (Asymmetric Locking) ----------

    @app.post("/api/predictions", status_code=201)
    def place_prediction(body: PredictionBody, auth: tuple[str, str] = Depends(require_auth)) -> dict[str, Any]:
        try:
            return store.place_prediction(
                user_id=auth[0],
                market_id=body.market_id,
                side=body.side,
                stake_raw=body.stake,
            )
        except Exception as exc:
            _raise_http(exc)

    @app.put("/api/predictions/{pred_id}")
    @app.patch("/api/predictions/{pred_id}")
    @app.delete("/api/predictions/{pred_id}")
    def forbid_prediction_mutation(pred_id: str) -> None:
        raise HTTPException(
            status_code=403,
            detail="Predictions are permanently locked once confirmed and cannot be edited or canceled by students.",
        )

    # ---------- Hidden /admin Operator Endpoints ----------

    @app.post("/api/admin/firebase")
    def admin_firebase_login(body: FirebaseLoginBody, request: Request) -> dict[str, Any]:
        ip = _client_ip(request)
        rate_limiter.check_and_record(f"adm_fb:{ip}", max_hits=20, window_seconds=60)
        try:
            claims = verifier(body.id_token)
            return store.login_firebase_operator(
                firebase_uid=claims["uid"],
                email=claims["email"],
                display_name=claims["name"],
                avatar_url=claims.get("picture", ""),
                email_verified=bool(claims.get("email_verified", False)),
            )
        except Exception as exc:
            _raise_http(exc)

    @app.post("/api/admin/logout")
    def admin_logout(auth: tuple[str, str] = Depends(require_operator)) -> dict[str, Any]:
        try:
            store.revoke_user_tokens(auth[0])
            return {"ok": True}
        except Exception as exc:
            _raise_http(exc)

    @app.get("/api/admin/state")
    def admin_state(auth: tuple[str, str] = Depends(require_operator)) -> dict[str, Any]:
        return store.get_state_snapshot(current_user_id=auth[0], include_operator=True)

    @app.post("/api/admin/matches", status_code=201)
    def admin_create_match(body: MatchCreateBody, auth: tuple[str, str] = Depends(require_operator)) -> dict[str, Any]:
        try:
            return {"match": store.create_match(auth[0], body.model_dump())}
        except Exception as exc:
            _raise_http(exc)

    @app.patch("/api/admin/matches/{match_id}")
    def admin_update_match(
        match_id: str, body: MatchUpdateBody, auth: tuple[str, str] = Depends(require_operator)
    ) -> dict[str, Any]:
        try:
            return {"match": store.update_match(auth[0], match_id, body.model_dump(exclude_none=True))}
        except Exception as exc:
            _raise_http(exc)

    @app.post("/api/admin/matches/{match_id}/end")
    def admin_end_match(
        match_id: str, auth: tuple[str, str] = Depends(require_operator)
    ) -> dict[str, Any]:
        try:
            return {"match": store.end_match(auth[0], match_id)}
        except Exception as exc:
            _raise_http(exc)

    @app.post("/api/admin/markets", status_code=201)
    def admin_create_market(body: MarketCreateBody, auth: tuple[str, str] = Depends(require_operator)) -> dict[str, Any]:
        try:
            return {"market": store.create_market(auth[0], body.model_dump())}
        except Exception as exc:
            _raise_http(exc)

    @app.patch("/api/admin/markets/{market_id}")
    def admin_edit_market(
        market_id: str, body: MarketEditBody, auth: tuple[str, str] = Depends(require_operator)
    ) -> dict[str, Any]:
        try:
            return {
                "market": store.edit_market(
                    auth[0], market_id, body.question, body.context_note, options=body.options
                )
            }
        except Exception as exc:
            _raise_http(exc)

    @app.post("/api/admin/markets/{market_id}/lock")
    def admin_lock_market(market_id: str, auth: tuple[str, str] = Depends(require_operator)) -> dict[str, Any]:
        try:
            return {"market": store.set_market_lock(auth[0], market_id, lock=True)}
        except Exception as exc:
            _raise_http(exc)

    @app.post("/api/admin/markets/{market_id}/reopen")
    def admin_reopen_market(market_id: str, auth: tuple[str, str] = Depends(require_operator)) -> dict[str, Any]:
        try:
            return {"market": store.set_market_lock(auth[0], market_id, lock=False)}
        except Exception as exc:
            _raise_http(exc)

    @app.post("/api/admin/markets/{market_id}/settle")
    def admin_settle_market(
        market_id: str, body: SettleBody, auth: tuple[str, str] = Depends(require_operator)
    ) -> dict[str, Any]:
        try:
            return {"market": store.settle_market(auth[0], market_id, body.outcome, body.note)}
        except Exception as exc:
            _raise_http(exc)

    @app.post("/api/admin/markets/{market_id}/reverse")
    def admin_reverse_market(
        market_id: str, body: ReverseBody, auth: tuple[str, str] = Depends(require_operator)
    ) -> dict[str, Any]:
        try:
            return store.reverse_settlement(auth[0], market_id, reopen=body.reopen, reason=body.reason)
        except Exception as exc:
            _raise_http(exc)

    @app.post("/api/admin/users/{user_id}/adjust")
    def admin_adjust_balance(
        user_id: str, body: AdjustBalanceBody, auth: tuple[str, str] = Depends(require_operator)
    ) -> dict[str, Any]:
        try:
            return {"user": store.adjust_user_balance(auth[0], user_id, body.delta, body.reason)}
        except Exception as exc:
            _raise_http(exc)

    @app.post("/api/admin/users/{user_id}/test-status")
    def admin_set_user_test_status(
        user_id: str, body: TestUserStatusBody, auth: tuple[str, str] = Depends(require_operator)
    ) -> dict[str, Any]:
        try:
            return {"user": store.set_user_test_status(auth[0], user_id, body.is_test_user)}
        except Exception as exc:
            _raise_http(exc)

    @app.delete("/api/admin/users/{user_id}")
    def admin_delete_user(
        user_id: str, auth: tuple[str, str] = Depends(require_operator)
    ) -> dict[str, Any]:
        try:
            return store.delete_user(auth[0], user_id)
        except Exception as exc:
            _raise_http(exc)

    return app


app = create_app()

if __name__ == "__main__":
    import uvicorn

    cfg = load_settings()
    uvicorn.run("backend.main:app", host=cfg.host, port=cfg.port, reload=False)
