"""FastAPI application entrypoint for CampusArena."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any, Callable

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend.config import BASE_DIR, Settings, load_settings
from backend.firebase_auth import FirebaseTokenVerifier
from backend.store import SUPPORTED_SPORTS, CampusArenaStore, utc_now

FRONTEND_DIR = BASE_DIR / "frontend"


class FirebaseLoginBody(BaseModel):
    id_token: str


class RegisterBody(BaseModel):
    handle: str
    display_name: str
    password: str
    house: str = "Campus General"
    favorite_sport: str = "Cricket"


class LoginBody(BaseModel):
    handle: str
    password: str


class PreferencesBody(BaseModel):
    favorite_sport: str
    house: str | None = None
    display_name: str | None = None


class PredictionBody(BaseModel):
    market_id: str
    side: str
    stake: float = Field(gt=0)


class MatchCreateBody(BaseModel):
    sport: str
    title: str
    team_a: str
    team_b: str
    score_a: str = "0"
    score_b: str = "0"
    status: str = "UPCOMING"
    period_info: str = ""
    venue: str = ""
    start_time: str = ""
    commentary: str = ""
    player_stats: list[dict[str, Any]] = []


class MatchUpdateBody(BaseModel):
    sport: str | None = None
    title: str | None = None
    team_a: str | None = None
    team_b: str | None = None
    score_a: str | None = None
    score_b: str | None = None
    status: str | None = None
    period_info: str | None = None
    venue: str | None = None
    start_time: str | None = None
    commentary: str | None = None
    player_stats: list[dict[str, Any]] | None = None


class MarketCreateBody(BaseModel):
    sport: str
    question: str
    match_id: str | None = None
    context_note: str = ""
    options: list[str] | None = None


class MarketEditBody(BaseModel):
    question: str
    context_note: str = ""
    options: list[str] | None = None


class SettleBody(BaseModel):
    outcome: str
    note: str = ""


class ReverseBody(BaseModel):
    reopen: bool = False
    reason: str = ""


class AdjustBalanceBody(BaseModel):
    delta: float
    reason: str


def _raise_http(exc: Exception) -> None:
    if isinstance(exc, PermissionError):
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    if isinstance(exc, KeyError):
        raise HTTPException(status_code=404, detail=str(exc).strip("'")) from exc
    if isinstance(exc, ValueError):
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if isinstance(exc, RuntimeError):
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    raise HTTPException(status_code=500, detail=f"Server error: {exc}") from exc


def create_app(
    settings: Settings | None = None,
    db_path: str | None = None,
    seed_demo: bool = True,
    token_verifier: Callable[[str], dict[str, Any]] | None = None,
) -> FastAPI:
    cfg = settings or load_settings()
    store = CampusArenaStore(cfg, db_path=db_path, seed_demo=seed_demo)
    verifier = token_verifier or FirebaseTokenVerifier(cfg).verify

    app = FastAPI(title="CampusArena API", version="2.0.0", docs_url="/api/docs", redoc_url=None)
    app.state.settings = cfg
    app.state.store = store

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.allowed_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    if FRONTEND_DIR.exists():
        app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")

    def get_optional_auth(
        authorization: str | None = Header(default=None),
        token: str | None = Query(default=None),
    ) -> tuple[str, str] | None:
        raw = ""
        if authorization and authorization.startswith("Bearer "):
            raw = authorization[7:].strip()
        elif token:
            raw = token.strip()
        if not raw:
            return None
        return store.verify_token(raw)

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
    def serve_public_home() -> FileResponse:
        return FileResponse(str(FRONTEND_DIR / "index.html"), headers={"Cache-Control": "no-store"})

    @app.get("/admin", include_in_schema=False)
    @app.get("/admin/", include_in_schema=False)
    def serve_admin_portal() -> FileResponse:
        return FileResponse(str(FRONTEND_DIR / "admin.html"), headers={"Cache-Control": "no-store"})

    # ---------- Public Config & State ----------

    @app.get("/api/health")
    def health() -> dict[str, Any]:
        return {"status": "ok", "service": "CampusArena", "time": utc_now()}

    @app.get("/api/public-config")
    def public_config() -> dict[str, Any]:
        return {
            "firebase_enabled": cfg.firebase_enabled,
            "firebase_config": cfg.firebase_web_config,
            "allow_local_auth": cfg.allow_local_auth,
            "sports": SUPPORTED_SPORTS,
        }

    @app.get("/api/state")
    def get_state(auth: tuple[str, str] | None = Depends(get_optional_auth)) -> dict[str, Any]:
        uid = auth[0] if auth else None
        return store.get_state_snapshot(current_user_id=uid, include_operator=False)

    @app.get("/api/events")
    async def sse_events(request: Request) -> StreamingResponse:
        loop = asyncio.get_running_loop()
        q = store.broadcaster.subscribe(loop)

        async def event_stream():
            try:
                yield 'event: connected\ndata: {"ok":true}\n\n'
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

        return StreamingResponse(
            event_stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "Connection": "keep-alive"},
        )

    # ---------- Student Authentication ----------

    @app.post("/api/auth/firebase")
    def auth_firebase(body: FirebaseLoginBody) -> dict[str, Any]:
        try:
            claims = verifier(body.id_token)
            return store.upsert_firebase_google_user(
                firebase_uid=claims["uid"],
                email=claims["email"],
                display_name=claims["name"],
                avatar_url=claims.get("picture", ""),
            )
        except Exception as exc:
            _raise_http(exc)

    @app.post("/api/auth/register", status_code=201)
    def register_local(body: RegisterBody) -> dict[str, Any]:
        if not cfg.allow_local_auth:
            raise HTTPException(status_code=403, detail="Please sign in with Google.")
        try:
            return store.register_student(
                handle=body.handle,
                display_name=body.display_name,
                password=body.password,
                house=body.house,
                favorite_sport=body.favorite_sport,
            )
        except Exception as exc:
            _raise_http(exc)

    @app.post("/api/auth/login")
    def login_local(body: LoginBody) -> dict[str, Any]:
        if not cfg.allow_local_auth:
            raise HTTPException(status_code=403, detail="Please sign in with Google.")
        try:
            return store.student_login(handle=body.handle, password=body.password)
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

    @app.post("/api/admin/login")
    def admin_login(body: LoginBody) -> dict[str, Any]:
        try:
            return store.admin_login(handle=body.handle, password=body.password)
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
            return {"market": store.reverse_settlement(auth[0], market_id, reopen=body.reopen, reason=body.reason)}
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

    return app


app = create_app()

if __name__ == "__main__":
    import uvicorn

    cfg = load_settings()
    uvicorn.run("backend.main:app", host=cfg.host, port=cfg.port, reload=False)
