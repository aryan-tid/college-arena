"""Transactional SQLite store for CampusArena (Zero-Cash Model B Shared-Pool Engine)."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import math
import re
import secrets
import sqlite3
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Any

from backend.config import PLACEHOLDER_SECRETS, Settings

logger = logging.getLogger("campusarena")

STARTING_POINTS = 1000.0
MIN_STAKE = 10.0
_HANDLE_RE = re.compile(r"^[a-z0-9._-]{3,32}$")
SUPPORTED_SPORTS = [
    "Cricket",
    "Football",
    "Badminton",
    "Carrom",
    "Chess",
    "Kho Kho",
    "Volleyball",
    "Table Tennis",
]
ALLOWED_MATCH_STATUSES = {"UPCOMING", "LIVE", "PAST"}


def _normalize_match_status(raw: str | None) -> str:
    val = str(raw or "UPCOMING").strip().upper()
    if val == "COMPLETED":
        return "PAST"
    if val == "BREAK":
        return "LIVE"
    return val


def _parse_iso_datetime(raw: str | None) -> datetime | None:
    s = str(raw or "").strip()
    if not s:
        return None
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).replace(microsecond=0)


def _resolve_match_status(stored_status: str, scheduled_at: str, now_dt: datetime | None = None) -> str:
    status = _normalize_match_status(stored_status)
    if status == "PAST":
        return "PAST"
    if status == "LIVE":
        return "LIVE"
    sched_dt = _parse_iso_datetime(scheduled_at)
    if sched_dt is not None:
        current = now_dt or datetime.now(timezone.utc)
        if current >= sched_dt:
            return "LIVE"
    return "UPCOMING"


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def round_pts(val: float) -> float:
    return round(float(val), 2)


def hash_password(password: str, salt: str | None = None) -> str:
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000)
    return f"pbkdf2_sha256${salt}${digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, salt, hex_digest = stored.split("$", 2)
        if scheme != "pbkdf2_sha256":
            return False
        candidate = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000).hex()
        return hmac.compare_digest(candidate, hex_digest)
    except ValueError:
        return False


class EventBroadcaster:
    """Thread-safe + asyncio-compatible SSE pub/sub."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subscribers: list[tuple[asyncio.AbstractEventLoop, asyncio.Queue[str]]] = []

    def subscribe(self, loop: asyncio.AbstractEventLoop) -> asyncio.Queue[str]:
        q: asyncio.Queue[str] = asyncio.Queue(maxsize=64)
        with self._lock:
            self._subscribers.append((loop, q))
        return q

    def unsubscribe(self, q: asyncio.Queue[str]) -> None:
        with self._lock:
            self._subscribers = [(lp, sub_q) for lp, sub_q in self._subscribers if sub_q is not q]

    def publish(self, event_type: str, payload: dict[str, Any]) -> None:
        msg = f"event: {event_type}\ndata: {json.dumps(payload)}\n\n"
        with self._lock:
            for loop, q in list(self._subscribers):
                if loop.is_closed():
                    continue
                try:
                    loop.call_soon_threadsafe(self._safe_put, q, msg)
                except RuntimeError:
                    pass

    @staticmethod
    def _safe_put(q: asyncio.Queue[str], msg: str) -> None:
        try:
            q.put_nowait(msg)
        except asyncio.QueueFull:
            pass


class CampusArenaStore:
    """SQLite WAL + BEGIN IMMEDIATE transactional store."""

    def __init__(self, settings: Settings, db_path: str | None = None, seed_demo: bool = True) -> None:
        self.settings = settings
        self.db_path = db_path or settings.db_path
        self.seed_demo_enabled = seed_demo
        self.db_lock = threading.RLock()
        self.broadcaster = EventBroadcaster()
        self._public_cache: dict[str, Any] | None = None
        self._public_version: int = 0
        self._init_schema()
        self._signing_secret = self._resolve_signing_secret()
        self._seed_initial_data()

    def _invalidate_public_cache(self) -> None:
        self._public_cache = None
        self._public_version += 1

    def _resolve_signing_secret(self) -> str:
        configured = (self.settings.secret or "").strip()
        if configured and configured not in PLACEHOLDER_SECRETS:
            return configured
        with self.db_lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                row = conn.execute(
                    "SELECT value FROM app_meta WHERE key = 'session_secret'"
                ).fetchone()
                if row and row["value"]:
                    secret = row["value"]
                else:
                    secret = secrets.token_hex(32)
                    conn.execute(
                        "INSERT INTO app_meta (key, value) VALUES ('session_secret', ?)",
                        (secret,),
                    )
                conn.execute("COMMIT")
                return secret
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.close()

    def create_token(self, user_id: str, role: str, token_version: int = 1) -> str:
        exp = int(time.time()) + 60 * 60 * 24 * 7
        payload = f"{user_id}|{role}|{token_version}|{exp}"
        sig = hmac.new(self._signing_secret.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
        return f"{payload}|{sig}"

    def verify_token(self, token: str) -> tuple[str, str] | None:
        try:
            parts = token.split("|")
            if len(parts) != 5:
                return None
            user_id, role, ver_s, exp_s, sig = parts
            if int(exp_s) < int(time.time()):
                return None
            payload = f"{user_id}|{role}|{ver_s}|{exp_s}"
            expected = hmac.new(self._signing_secret.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
            if not hmac.compare_digest(sig, expected):
                return None
            ver = int(ver_s)
        except (ValueError, TypeError):
            return None

        with self.db_lock:
            conn = self._connect()
            try:
                row = conn.execute(
                    "SELECT role, token_version FROM users WHERE id = ?",
                    (user_id,),
                ).fetchone()
            finally:
                conn.close()
        if not row or row["role"] != role or int(row["token_version"]) != ver:
            return None
        return user_id, role

    def revoke_user_tokens(self, user_id: str) -> None:
        with self.db_lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                conn.execute(
                    "UPDATE users SET token_version = token_version + 1 WHERE id = ?",
                    (user_id,),
                )
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.close()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, timeout=30.0, isolation_level=None, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout=30000")
        conn.execute("PRAGMA foreign_keys=ON")
        return conn

    def _init_schema(self) -> None:
        with self.db_lock:
            conn = self._connect()
            try:
                conn.execute("PRAGMA journal_mode=WAL")
                conn.executescript(
                    """
                    CREATE TABLE IF NOT EXISTS users (
                        id TEXT PRIMARY KEY,
                        handle TEXT UNIQUE NOT NULL,
                        firebase_uid TEXT,
                        email TEXT,
                        avatar_url TEXT NOT NULL DEFAULT '',
                        display_name TEXT NOT NULL,
                        house TEXT NOT NULL DEFAULT 'Campus General',
                        favorite_sport TEXT NOT NULL DEFAULT 'Cricket',
                        role TEXT NOT NULL CHECK (role IN ('student', 'operator')),
                        password_hash TEXT NOT NULL DEFAULT '',
                        points REAL NOT NULL DEFAULT 1000.0,
                        total_staked REAL NOT NULL DEFAULT 0.0,
                        total_won REAL NOT NULL DEFAULT 0.0,
                        predictions_count INTEGER NOT NULL DEFAULT 0,
                        wins_count INTEGER NOT NULL DEFAULT 0,
                        current_streak INTEGER NOT NULL DEFAULT 0,
                        best_streak INTEGER NOT NULL DEFAULT 0,
                        token_version INTEGER NOT NULL DEFAULT 1,
                        is_test_user INTEGER NOT NULL DEFAULT 0,
                        created_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS app_meta (
                        key TEXT PRIMARY KEY,
                        value TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS matches (
                        id TEXT PRIMARY KEY,
                        sport TEXT NOT NULL,
                        title TEXT NOT NULL,
                        team_a TEXT NOT NULL,
                        team_b TEXT NOT NULL,
                        status TEXT NOT NULL DEFAULT 'UPCOMING',
                        venue TEXT NOT NULL DEFAULT '',
                        scheduled_at TEXT NOT NULL DEFAULT '',
                        ended_at TEXT NOT NULL DEFAULT '',
                        updated_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS markets (
                        id TEXT PRIMARY KEY,
                        match_id TEXT,
                        sport TEXT NOT NULL,
                        question TEXT NOT NULL,
                        context_note TEXT NOT NULL DEFAULT '',
                        options_json TEXT NOT NULL DEFAULT '["YES", "NO"]',
                        pools_json TEXT NOT NULL DEFAULT '{}',
                        status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'LOCKED', 'SETTLED', 'VOIDED')),
                        yes_pool REAL NOT NULL DEFAULT 0.0,
                        no_pool REAL NOT NULL DEFAULT 0.0,
                        outcome TEXT,
                        settlement_batch_id TEXT,
                        settlement_note TEXT NOT NULL DEFAULT '',
                        created_by TEXT NOT NULL,
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL,
                        settled_at TEXT,
                        FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE SET NULL
                    );

                    CREATE TABLE IF NOT EXISTS predictions (
                        id TEXT PRIMARY KEY,
                        market_id TEXT NOT NULL,
                        user_id TEXT NOT NULL,
                        side TEXT NOT NULL,
                        stake REAL NOT NULL CHECK (stake > 0),
                        status TEXT NOT NULL DEFAULT 'LOCKED' CHECK (status IN ('LOCKED', 'WON', 'LOST', 'REFUNDED')),
                        payout REAL NOT NULL DEFAULT 0.0,
                        net_profit REAL NOT NULL DEFAULT 0.0,
                        prev_streak INTEGER NOT NULL DEFAULT 0,
                        prev_best_streak INTEGER NOT NULL DEFAULT 0,
                        locked_at TEXT NOT NULL,
                        settled_at TEXT,
                        FOREIGN KEY (market_id) REFERENCES markets(id) ON DELETE CASCADE,
                        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                    );

                    CREATE TABLE IF NOT EXISTS ledger (
                        id TEXT PRIMARY KEY,
                        user_id TEXT NOT NULL,
                        market_id TEXT,
                        prediction_id TEXT,
                        batch_id TEXT,
                        tx_type TEXT NOT NULL,
                        amount REAL NOT NULL,
                        balance_after REAL NOT NULL,
                        note TEXT NOT NULL DEFAULT '',
                        actor_id TEXT NOT NULL,
                        created_at TEXT NOT NULL,
                        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                    );

                    CREATE TABLE IF NOT EXISTS audit_logs (
                        id TEXT PRIMARY KEY,
                        actor_id TEXT NOT NULL,
                        actor_name TEXT NOT NULL,
                        action TEXT NOT NULL,
                        target_type TEXT NOT NULL,
                        target_id TEXT NOT NULL,
                        details_json TEXT NOT NULL DEFAULT '{}',
                        created_at TEXT NOT NULL
                    );

                    CREATE INDEX IF NOT EXISTS idx_predictions_market ON predictions(market_id);
                    CREATE INDEX IF NOT EXISTS idx_predictions_user ON predictions(user_id);
                    CREATE INDEX IF NOT EXISTS idx_predictions_user_locked ON predictions(user_id, locked_at DESC);
                    CREATE INDEX IF NOT EXISTS idx_predictions_status_user ON predictions(status, user_id);
                    CREATE INDEX IF NOT EXISTS idx_ledger_user ON ledger(user_id);
                    CREATE INDEX IF NOT EXISTS idx_ledger_user_created ON ledger(user_id, created_at DESC);
                    CREATE INDEX IF NOT EXISTS idx_ledger_batch ON ledger(batch_id);
                    CREATE INDEX IF NOT EXISTS idx_users_leaderboard ON users(role, is_test_user, points DESC, wins_count DESC, created_at ASC);
                    """
                )
                self._migrate_mcq_schema(conn)
            finally:
                conn.close()

    def _migrate_mcq_schema(self, conn: sqlite3.Connection) -> None:
        """Upgrade existing databases cleanly to support MCQ options & pools."""
        user_cols = {r["name"] for r in conn.execute("PRAGMA table_info(users)").fetchall()}
        if "token_version" not in user_cols:
            conn.execute("ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1")
        if "is_test_user" not in user_cols:
            conn.execute("ALTER TABLE users ADD COLUMN is_test_user INTEGER NOT NULL DEFAULT 0")

        user_ddl_row = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='users'"
        ).fetchone()
        if user_ddl_row and "firebase_uid TEXT UNIQUE" in (user_ddl_row["sql"] or ""):
            conn.execute("PRAGMA foreign_keys=OFF")
            try:
                conn.execute("BEGIN IMMEDIATE")
                conn.execute(
                    """
                    CREATE TABLE users_new (
                        id TEXT PRIMARY KEY,
                        handle TEXT UNIQUE NOT NULL,
                        firebase_uid TEXT,
                        email TEXT,
                        avatar_url TEXT NOT NULL DEFAULT '',
                        display_name TEXT NOT NULL,
                        house TEXT NOT NULL DEFAULT 'Campus General',
                        favorite_sport TEXT NOT NULL DEFAULT 'Cricket',
                        role TEXT NOT NULL CHECK (role IN ('student', 'operator')),
                        password_hash TEXT NOT NULL DEFAULT '',
                        points REAL NOT NULL DEFAULT 1000.0,
                        total_staked REAL NOT NULL DEFAULT 0.0,
                        total_won REAL NOT NULL DEFAULT 0.0,
                        predictions_count INTEGER NOT NULL DEFAULT 0,
                        wins_count INTEGER NOT NULL DEFAULT 0,
                        current_streak INTEGER NOT NULL DEFAULT 0,
                        best_streak INTEGER NOT NULL DEFAULT 0,
                        token_version INTEGER NOT NULL DEFAULT 1,
                        is_test_user INTEGER NOT NULL DEFAULT 0,
                        created_at TEXT NOT NULL
                    )
                    """
                )
                conn.execute(
                    """
                    INSERT INTO users_new (
                        id, handle, firebase_uid, email, avatar_url, display_name,
                        house, favorite_sport, role, password_hash, points,
                        total_staked, total_won, predictions_count, wins_count,
                        current_streak, best_streak, token_version, is_test_user, created_at
                    )
                    SELECT
                        id, handle, firebase_uid, email, avatar_url, display_name,
                        house, favorite_sport, role, password_hash, points,
                        total_staked, total_won, predictions_count, wins_count,
                        current_streak, best_streak, token_version, is_test_user, created_at
                    FROM users
                    """
                )
                conn.execute("DROP TABLE users")
                conn.execute("ALTER TABLE users_new RENAME TO users")
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.execute("PRAGMA foreign_keys=ON")

        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_firebase_role "
            "ON users(firebase_uid, role) WHERE firebase_uid IS NOT NULL"
        )

        cols = {r["name"] for r in conn.execute("PRAGMA table_info(markets)").fetchall()}
        if "options_json" not in cols:
            conn.execute("ALTER TABLE markets ADD COLUMN options_json TEXT NOT NULL DEFAULT '[\"YES\", \"NO\"]'")
        if "pools_json" not in cols:
            conn.execute("ALTER TABLE markets ADD COLUMN pools_json TEXT NOT NULL DEFAULT '{}'")
            rows = conn.execute("SELECT id, yes_pool, no_pool FROM markets").fetchall()
            for r in rows:
                pools = {"YES": round_pts(r["yes_pool"]), "NO": round_pts(r["no_pool"])}
                conn.execute("UPDATE markets SET pools_json = ? WHERE id = ?", (json.dumps(pools), r["id"]))

        pred_ddl_row = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='predictions'"
        ).fetchone()
        if pred_ddl_row and "CHECK (side IN ('YES', 'NO'))" in (pred_ddl_row["sql"] or ""):
            conn.execute("PRAGMA foreign_keys=OFF")
            try:
                conn.execute("BEGIN IMMEDIATE")
                conn.execute(
                    """
                    CREATE TABLE predictions_new (
                        id TEXT PRIMARY KEY,
                        market_id TEXT NOT NULL,
                        user_id TEXT NOT NULL,
                        side TEXT NOT NULL,
                        stake REAL NOT NULL CHECK (stake > 0),
                        status TEXT NOT NULL DEFAULT 'LOCKED' CHECK (status IN ('LOCKED', 'WON', 'LOST', 'REFUNDED')),
                        payout REAL NOT NULL DEFAULT 0.0,
                        net_profit REAL NOT NULL DEFAULT 0.0,
                        prev_streak INTEGER NOT NULL DEFAULT 0,
                        prev_best_streak INTEGER NOT NULL DEFAULT 0,
                        locked_at TEXT NOT NULL,
                        settled_at TEXT,
                        FOREIGN KEY (market_id) REFERENCES markets(id) ON DELETE CASCADE,
                        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                    )
                    """
                )
                conn.execute("INSERT INTO predictions_new SELECT * FROM predictions")
                conn.execute("DROP TABLE predictions")
                conn.execute("ALTER TABLE predictions_new RENAME TO predictions")
                conn.execute("CREATE INDEX IF NOT EXISTS idx_predictions_market ON predictions(market_id)")
                conn.execute("CREATE INDEX IF NOT EXISTS idx_predictions_user ON predictions(user_id)")
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.execute("PRAGMA foreign_keys=ON")

        match_cols = {r["name"] for r in conn.execute("PRAGMA table_info(matches)").fetchall()}
        if "score_a" in match_cols or "scheduled_at" not in match_cols or "ended_at" not in match_cols:
            conn.execute("PRAGMA foreign_keys=OFF")
            try:
                conn.execute("BEGIN IMMEDIATE")
                conn.execute(
                    """
                    CREATE TABLE matches_new (
                        id TEXT PRIMARY KEY,
                        sport TEXT NOT NULL,
                        title TEXT NOT NULL,
                        team_a TEXT NOT NULL,
                        team_b TEXT NOT NULL,
                        status TEXT NOT NULL DEFAULT 'UPCOMING',
                        venue TEXT NOT NULL DEFAULT '',
                        scheduled_at TEXT NOT NULL DEFAULT '',
                        ended_at TEXT NOT NULL DEFAULT '',
                        updated_at TEXT NOT NULL
                    )
                    """
                )
                rows = conn.execute("SELECT * FROM matches").fetchall()
                for r in rows:
                    norm_status = _normalize_match_status(r["status"])
                    if norm_status not in ALLOWED_MATCH_STATUSES:
                        norm_status = "UPCOMING"
                    sched_raw = r["scheduled_at"] if "scheduled_at" in match_cols else ""
                    if not sched_raw and "start_time" in match_cols and r["start_time"]:
                        parsed = _parse_iso_datetime(r["start_time"])
                        if parsed:
                            sched_raw = parsed.isoformat()
                    ended_raw = (
                        r["ended_at"]
                        if "ended_at" in match_cols
                        else (r["updated_at"] if norm_status == "PAST" else "")
                    )
                    conn.execute(
                        """
                        INSERT INTO matches_new (
                            id, sport, title, team_a, team_b, status,
                            venue, scheduled_at, ended_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            r["id"],
                            r["sport"],
                            r["title"],
                            r["team_a"],
                            r["team_b"],
                            norm_status,
                            r["venue"] or "",
                            sched_raw or "",
                            ended_raw or "",
                            r["updated_at"],
                        ),
                    )
                conn.execute("DROP TABLE matches")
                conn.execute("ALTER TABLE matches_new RENAME TO matches")
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.execute("PRAGMA foreign_keys=ON")

        conn.execute("CREATE INDEX IF NOT EXISTS idx_predictions_user_locked ON predictions(user_id, locked_at DESC)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_predictions_status_user ON predictions(status, user_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_ledger_user_created ON ledger(user_id, created_at DESC)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_users_leaderboard ON users(role, is_test_user, points DESC, wins_count DESC, created_at ASC)")

    def _seed_initial_data(self) -> None:
            conn = self._connect()
            try:
                now = utc_now()
                op_row = conn.execute(
                    "SELECT id, email FROM users WHERE role = 'operator' ORDER BY created_at ASC LIMIT 1"
                ).fetchone()
                if not op_row:
                    op_id = "usr_operator_1"
                    conn.execute(
                        """
                        INSERT INTO users (
                            id, handle, email, display_name, house, favorite_sport, role,
                            password_hash, points, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, 'operator', '', ?, ?)
                        """,
                        (
                            op_id,
                            self.settings.operator_handle,
                            self.settings.operator_email,
                            "Tournament Desk",
                            "Sports Council",
                            "Cricket",
                            STARTING_POINTS,
                            now,
                        ),
                    )
                    conn.execute(
                        """
                        INSERT INTO ledger (id, user_id, tx_type, amount, balance_after, note, actor_id, created_at)
                        VALUES (?, ?, 'WELCOME_BONUS', ?, ?, ?, ?, ?)
                        """,
                        (
                            f"led_{secrets.token_hex(6)}",
                            op_id,
                            STARTING_POINTS,
                            STARTING_POINTS,
                            "Initial operator allocation (zero-cash points)",
                            op_id,
                            now,
                        ),
                    )
                elif (op_row["email"] or "").strip().lower() != self.settings.operator_email:
                    conn.execute(
                        "UPDATE users SET email = ?, firebase_uid = NULL, token_version = token_version + 1 WHERE id = ?",
                        (self.settings.operator_email, op_row["id"]),
                    )

                if not self.seed_demo_enabled:
                    return
                seeded_meta = conn.execute(
                    "SELECT value FROM app_meta WHERE key = 'demo_seeded'"
                ).fetchone()
                if seeded_meta and seeded_meta["value"] == "1":
                    return
                existing_matches = conn.execute("SELECT COUNT(*) AS c FROM matches").fetchone()["c"]
                if existing_matches > 0:
                    conn.execute(
                        "INSERT OR REPLACE INTO app_meta (key, value) VALUES ('demo_seeded', '1')"
                    )
                    return

                sample_students = [
                    ("usr_stu_aarav", "23cs041", "Aarav Kulkarni", "Nilgiri House", "Cricket", "demo123"),
                    ("usr_stu_diya", "23ec019", "Diya Menon", "Vindhya House", "Badminton", "demo123"),
                    ("usr_stu_rohit", "22me088", "Rohit Sharma", "Satpura House", "Football", "demo123"),
                    ("usr_stu_zoya", "24cs105", "Zoya Khan", "Aravali House", "Chess", "demo123"),
                    ("usr_stu_karthik", "23ee062", "Karthik Nair", "Shivalik House", "Volleyball", "demo123"),
                ]
                for uid, handle, name, house, fav, pwd in sample_students:
                    cur = conn.execute(
                        """
                        INSERT OR IGNORE INTO users (
                            id, handle, display_name, house, favorite_sport, role,
                            password_hash, points, created_at
                        ) VALUES (?, ?, ?, ?, ?, 'student', ?, ?, ?)
                        """,
                        (uid, handle, name, house, fav, hash_password(pwd), STARTING_POINTS, now),
                    )
                    if cur.rowcount > 0:
                        conn.execute(
                            """
                            INSERT INTO ledger (id, user_id, tx_type, amount, balance_after, note, actor_id, created_at)
                            VALUES (?, ?, 'WELCOME_BONUS', ?, ?, ?, 'system', ?)
                            """,
                            (
                                f"led_{secrets.token_hex(6)}",
                                uid,
                                STARTING_POINTS,
                                STARTING_POINTS,
                                "Welcome campus allocation (1,000 free pts)",
                                now,
                            ),
                        )

                now_dt = datetime.now(timezone.utc).replace(microsecond=0)
                matches_seed = [
                    (
                        "mat_cricket_1",
                        "Cricket",
                        "Inter-Hostel T20 Semi-Final",
                        "Nilgiri Strikers",
                        "Vindhya Royals",
                        "LIVE",
                        "Main Oval Ground",
                        (now_dt - timedelta(minutes=45)).isoformat(),
                        "",
                    ),
                    (
                        "mat_football_1",
                        "Football",
                        "Dean's Cup Quarter-Final",
                        "Anatomy XI",
                        "Physiology XI",
                        "LIVE",
                        "Central Turf Pitch",
                        (now_dt - timedelta(minutes=30)).isoformat(),
                        "",
                    ),
                    (
                        "mat_badminton_1",
                        "Badminton",
                        "Men's Singles Championship",
                        "Rohan Verma",
                        "Kabir Nair",
                        "LIVE",
                        "SAC Indoor Court 1",
                        (now_dt - timedelta(minutes=20)).isoformat(),
                        "",
                    ),
                    (
                        "mat_carrom_1",
                        "Carrom",
                        "Board Masters Knockout",
                        "Hostel 4 Aces",
                        "Hostel 7 Kings",
                        "LIVE",
                        "Common Room Hall B",
                        (now_dt - timedelta(minutes=15)).isoformat(),
                        "",
                    ),
                    (
                        "mat_chess_1",
                        "Chess",
                        "Rapid Open — Board 1",
                        "Ananya Iyer (2140)",
                        "Siddharth Rao (2095)",
                        "LIVE",
                        "Seminar Hall 204",
                        (now_dt - timedelta(minutes=10)).isoformat(),
                        "",
                    ),
                    (
                        "mat_khokho_1",
                        "Kho Kho",
                        "Floodlight Semis",
                        "Batch 2023",
                        "Batch 2024",
                        "UPCOMING",
                        "Red Clay Arena",
                        (now_dt + timedelta(minutes=45)).isoformat(),
                        "",
                    ),
                    (
                        "mat_volleyball_1",
                        "Volleyball",
                        "Quad Court Clash",
                        "Pathology Spikers",
                        "Pharma Falcons",
                        "UPCOMING",
                        "North Quad Court",
                        (now_dt + timedelta(hours=2)).isoformat(),
                        "",
                    ),
                    (
                        "mat_tt_1",
                        "Table Tennis",
                        "Auditorium Women's Final",
                        "Meera Sen",
                        "Tanya Bose",
                        "PAST",
                        "Old Auditorium Stage",
                        (now_dt - timedelta(hours=3)).isoformat(),
                        (now_dt - timedelta(hours=1)).isoformat(),
                    ),
                ]
                for row in matches_seed:
                    conn.execute(
                        """
                        INSERT INTO matches (
                            id, sport, title, team_a, team_b, status,
                            venue, scheduled_at, ended_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (*row, now),
                    )

                markets_seed = [
                    (
                        "mkt_cric_chase",
                        "mat_cricket_1",
                        "Cricket",
                        "Will Vindhya Royals chase down 157 inside 20 overs?",
                        "Settles YES if Vindhya Royals win in regulation.",
                        "OPEN",
                    ),
                    (
                        "mkt_cric_sixes",
                        "mat_cricket_1",
                        "Cricket",
                        "Will at least 2 sixes be hit in the final 3 overs?",
                        "Legal deliveries from 17.1 to 20.0 overs.",
                        "OPEN",
                    ),
                    (
                        "mkt_foot_goal",
                        "mat_football_1",
                        "Football",
                        "Will Physiology XI score an equalizer before full-time?",
                        "Regulation 90 + stoppage time.",
                        "OPEN",
                        ["YES", "NO"],
                    ),
                    (
                        "mkt_foot_winner",
                        "mat_football_1",
                        "Football",
                        "Full-Time Match Result: Who takes the Quarter-Final?",
                        "90 mins + stoppage time.",
                        "OPEN",
                        ["Anatomy XI", "Draw", "Physiology XI"],
                    ),
                    (
                        "mkt_bad_set3",
                        "mat_badminton_1",
                        "Badminton",
                        "Will Rohan Verma close out Set 3 without going to deuce?",
                        "YES if winner reaches 21 while loser has <= 19.",
                        "OPEN",
                        ["YES", "NO"],
                    ),
                    (
                        "mkt_carrom_queen",
                        "mat_carrom_1",
                        "Carrom",
                        "Will Hostel 4 Aces hold their lead to win on Board 8?",
                        "Includes bonus Queen points across all 8 boards.",
                        "OPEN",
                        ["YES", "NO"],
                    ),
                    (
                        "mkt_chess_win",
                        "mat_chess_1",
                        "Chess",
                        "Will Board 1 end in a decisive result (not a draw)?",
                        "Settles YES if either player scores 1.0.",
                        "OPEN",
                        ["YES", "NO"],
                    ),
                    (
                        "mkt_kho_opener",
                        "mat_khokho_1",
                        "Kho Kho",
                        "Will Batch 2023 score 10+ points in their first turn?",
                        "Locks at whistle.",
                        "OPEN",
                        ["YES", "NO"],
                    ),
                    (
                        "mkt_volley_set4",
                        "mat_volleyball_1",
                        "Volleyball",
                        "Will Pathology Spikers win the match in 4 sets?",
                        "Settles YES if Pathology takes Set 4.",
                        "OPEN",
                        ["YES", "NO"],
                    ),
                    (
                        "mkt_tt_settled",
                        "mat_tt_1",
                        "Table Tennis",
                        "Did Meera Sen win the Women's Singles Final in 5 sets?",
                        "Official umpire scorecard.",
                        "OPEN",
                        ["YES", "NO"],
                    ),
                ]
                for item in markets_seed:
                    if len(item) == 6:
                        mid, match_id, sport, question, ctx_note, mstatus = item
                        opts = ["YES", "NO"]
                    else:
                        mid, match_id, sport, question, ctx_note, mstatus, opts = item
                    pools_init = {o: 0.0 for o in opts}
                    conn.execute(
                        """
                        INSERT INTO markets (
                            id, match_id, sport, question, context_note, options_json, pools_json, status,
                            created_by, created_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'usr_operator_1', ?, ?)
                        """,
                        (mid, match_id, sport, question, ctx_note, json.dumps(opts), json.dumps(pools_init), mstatus, now, now),
                    )
                conn.execute("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('demo_seeded', '1')")
            finally:
                conn.close()

            self.place_prediction("usr_stu_aarav", "mkt_cric_chase", "NO", 150)
            self.place_prediction("usr_stu_diya", "mkt_cric_chase", "YES", 100)
            self.place_prediction("usr_stu_rohit", "mkt_cric_chase", "YES", 120)
            self.place_prediction("usr_stu_zoya", "mkt_cric_sixes", "YES", 140)
            self.place_prediction("usr_stu_karthik", "mkt_cric_sixes", "NO", 80)

            self.place_prediction("usr_stu_rohit", "mkt_foot_goal", "NO", 200)
            self.place_prediction("usr_stu_aarav", "mkt_foot_goal", "YES", 110)
            self.place_prediction("usr_stu_rohit", "mkt_foot_winner", "Anatomy XI", 150)
            self.place_prediction("usr_stu_diya", "mkt_foot_winner", "Draw", 80)
            self.place_prediction("usr_stu_zoya", "mkt_foot_winner", "Physiology XI", 120)

            self.place_prediction("usr_stu_diya", "mkt_bad_set3", "YES", 180)
            self.place_prediction("usr_stu_zoya", "mkt_bad_set3", "NO", 90)

            self.place_prediction("usr_stu_zoya", "mkt_chess_win", "YES", 150)
            self.place_prediction("usr_stu_karthik", "mkt_chess_win", "NO", 150)

            self.place_prediction("usr_stu_karthik", "mkt_volley_set4", "YES", 160)
            self.place_prediction("usr_stu_diya", "mkt_volley_set4", "NO", 80)

            self.place_prediction("usr_stu_aarav", "mkt_tt_settled", "YES", 100)
            self.place_prediction("usr_stu_rohit", "mkt_tt_settled", "NO", 100)
            self.settle_market("usr_operator_1", "mkt_tt_settled", "YES", "Official scorecard 3-2 (11-9 in 5th)")

    def _serialize_user(self, row: sqlite3.Row, settled_count: int | None = None) -> dict[str, Any]:
        return {
            "id": row["id"],
            "handle": row["handle"],
            "email": row["email"] or "",
            "avatar_url": row["avatar_url"] or "",
            "display_name": row["display_name"],
            "house": row["house"],
            "favorite_sport": row["favorite_sport"],
            "role": row["role"],
            "points": round_pts(row["points"]),
            "total_staked": round_pts(row["total_staked"]),
            "total_won": round_pts(row["total_won"]),
            "predictions_count": row["predictions_count"],
            "settled_predictions_count": settled_count if settled_count is not None else row["predictions_count"],
            "wins_count": row["wins_count"],
            "current_streak": row["current_streak"],
            "best_streak": row["best_streak"],
            "is_test_user": bool(row["is_test_user"]) if "is_test_user" in row.keys() else False,
            "created_at": row["created_at"],
        }

    def _serialize_public_user(self, row: sqlite3.Row, settled_count: int | None = None) -> dict[str, Any]:
        return {
            "id": row["id"],
            "avatar_url": row["avatar_url"] or "",
            "display_name": row["display_name"],
            "house": row["house"],
            "favorite_sport": row["favorite_sport"],
            "points": round_pts(row["points"]),
            "predictions_count": row["predictions_count"],
            "settled_predictions_count": settled_count if settled_count is not None else row["predictions_count"],
            "wins_count": row["wins_count"],
            "current_streak": row["current_streak"],
            "best_streak": row["best_streak"],
        }

    def _serialize_match(self, row: sqlite3.Row, now_dt: datetime | None = None) -> dict[str, Any]:
        scheduled_at = row["scheduled_at"] or ""
        status = _resolve_match_status(row["status"], scheduled_at, now_dt=now_dt)
        return {
            "id": row["id"],
            "sport": row["sport"],
            "title": row["title"],
            "team_a": row["team_a"],
            "team_b": row["team_b"],
            "status": status,
            "venue": row["venue"],
            "scheduled_at": scheduled_at,
            "ended_at": row["ended_at"] or "",
            "updated_at": row["updated_at"],
        }

    def _sync_due_matches_in_conn(self, conn: sqlite3.Connection, now_dt: datetime | None = None) -> list[str]:
        """Promote UPCOMING matches whose scheduled_at <= now to LIVE. Never auto-ends LIVE matches."""
        current = now_dt or datetime.now(timezone.utc).replace(microsecond=0)
        now_iso = current.isoformat()
        upcoming_rows = conn.execute(
            "SELECT id, status, scheduled_at FROM matches WHERE status = 'UPCOMING' AND scheduled_at != ''"
        ).fetchall()
        due_ids: list[str] = []
        for r in upcoming_rows:
            if _resolve_match_status(r["status"], r["scheduled_at"], now_dt=current) == "LIVE":
                due_ids.append(r["id"])
        if due_ids:
            for mid in due_ids:
                conn.execute(
                    "UPDATE matches SET status = 'LIVE', updated_at = ? WHERE id = ? AND status = 'UPCOMING'",
                    (now_iso, mid),
                )
            self._invalidate_public_cache()
        return due_ids

    def sync_due_matches(self) -> list[str]:
        """Check scheduled UPCOMING matches and publish SSE if any auto-transition to LIVE."""
        with self.db_lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                due_ids = self._sync_due_matches_in_conn(conn)
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.close()
        if due_ids:
            self._invalidate_public_cache()
            self.broadcaster.publish("match_update", {"match_ids": due_ids, "auto_live": True})
        return due_ids

    @staticmethod
    def _normalize_options(raw_options: Any) -> list[str]:
        if raw_options is None or raw_options == []:
            return ["YES", "NO"]
        if not isinstance(raw_options, list):
            raise ValueError("Options must be a list of choice labels.")
        cleaned: list[str] = []
        seen_lower: set[str] = set()
        for item in raw_options:
            label = str(item or "").strip()
            if not label:
                continue
            if len(label) > 48:
                raise ValueError("Each option label must be 48 characters or fewer.")
            low = label.lower()
            if low == "void":
                raise ValueError("'VOID' is reserved and cannot be used as a choice label.")
            if low not in seen_lower:
                seen_lower.add(low)
                cleaned.append(label)
        if len(cleaned) < 2 or len(cleaned) > 8:
            raise ValueError("Markets must have between 2 and 8 distinct options.")
        return cleaned

    def _serialize_market(
        self, row: sqlite3.Row, backers_map: dict[str, int] | None = None
    ) -> dict[str, Any]:
        try:
            opt_labels = json.loads(row["options_json"] or '["YES", "NO"]')
        except (json.JSONDecodeError, KeyError, IndexError):
            opt_labels = ["YES", "NO"]
        if not isinstance(opt_labels, list) or len(opt_labels) < 2:
            opt_labels = ["YES", "NO"]

        try:
            raw_pools = json.loads(row["pools_json"] or "{}")
        except (json.JSONDecodeError, KeyError, IndexError):
            raw_pools = {}
        if not raw_pools and opt_labels == ["YES", "NO"]:
            raw_pools = {"YES": round_pts(row["yes_pool"]), "NO": round_pts(row["no_pool"])}

        pools = {lbl: round_pts(raw_pools.get(lbl, 0.0)) for lbl in opt_labels}
        tot = round_pts(sum(pools.values()))
        funded_count = sum(1 for v in pools.values() if v > 0)
        is_unopposed = (funded_count <= 1) and tot > 0

        options_detail: list[dict[str, Any]] = []
        backers_map = backers_map or {}
        for idx, lbl in enumerate(opt_labels):
            p = pools[lbl]
            if tot > 0:
                pct = round((p / tot) * 100, 1)
            else:
                pct = round(100.0 / len(opt_labels), 1)
            other_pool = round_pts(tot - p)
            mult = round(tot / p, 2) if (p > 0 and other_pool > 0) else (1.0 if p > 0 else None)
            options_detail.append(
                {
                    "label": lbl,
                    "pool": p,
                    "pct": pct,
                    "multiplier": mult,
                    "backers": int(backers_map.get(lbl, 0)),
                    "index": idx,
                }
            )

        is_binary_yn = [o.upper() for o in opt_labels] == ["YES", "NO"]
        yp = options_detail[0]["pool"] if options_detail else 0.0
        np_ = options_detail[1]["pool"] if len(options_detail) > 1 else 0.0
        yes_pct = options_detail[0]["pct"] if options_detail else 50.0
        no_pct = options_detail[1]["pct"] if len(options_detail) > 1 else 50.0
        yes_mult = options_detail[0]["multiplier"] if options_detail else None
        no_mult = options_detail[1]["multiplier"] if len(options_detail) > 1 else None

        return {
            "id": row["id"],
            "match_id": row["match_id"],
            "sport": row["sport"],
            "question": row["question"],
            "context_note": row["context_note"],
            "options": options_detail,
            "is_binary_yes_no": is_binary_yn,
            "status": row["status"],
            "yes_pool": yp,
            "no_pool": np_,
            "total_pool": tot,
            "yes_pct": yes_pct,
            "no_pct": no_pct,
            "yes_multiplier": yes_mult,
            "no_multiplier": no_mult,
            "yes_backers": options_detail[0]["backers"] if options_detail else 0,
            "no_backers": options_detail[1]["backers"] if len(options_detail) > 1 else 0,
            "is_unopposed": is_unopposed,
            "outcome": row["outcome"],
            "settlement_batch_id": row["settlement_batch_id"],
            "settlement_note": row["settlement_note"],
            "created_by": row["created_by"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "settled_at": row["settled_at"],
        }

    def _log_audit(
        self,
        conn: sqlite3.Connection,
        actor_id: str,
        action: str,
        target_type: str,
        target_id: str,
        details: dict[str, Any],
    ) -> None:
        actor_row = conn.execute("SELECT display_name FROM users WHERE id = ?", (actor_id,)).fetchone()
        actor_name = actor_row["display_name"] if actor_row else actor_id
        conn.execute(
            """
            INSERT INTO audit_logs (id, actor_id, actor_name, action, target_type, target_id, details_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                f"aud_{secrets.token_hex(6)}",
                actor_id,
                actor_name,
                action,
                target_type,
                target_id,
                json.dumps(details),
                utc_now(),
            ),
        )

    def upsert_firebase_google_user(
        self,
        firebase_uid: str,
        email: str,
        display_name: str,
        avatar_url: str = "",
        email_verified: bool = True,
    ) -> dict[str, Any]:
        """Sign in or register a student via verified Firebase Google Auth."""
        email = (email or "").strip().lower()
        if email and not email_verified:
            raise PermissionError("A verified email address is required for Firebase sign-in.")
        avatar_url = avatar_url.strip() if avatar_url and avatar_url.strip().lower().startswith("https://") else ""
        display_name = (display_name or (email.split("@")[0] if email else "Campus Player")).strip()[:60]
        now = utc_now()
        is_new = False

        with self.db_lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                row = conn.execute(
                    "SELECT * FROM users WHERE firebase_uid = ? AND role = 'student'", (firebase_uid,)
                ).fetchone()
                if not row and email and email_verified:
                    row = conn.execute(
                        "SELECT * FROM users WHERE email = ? AND role = 'student'", (email,)
                    ).fetchone()
                    if row:
                        next_avatar = avatar_url or row["avatar_url"]
                        conn.execute(
                            "UPDATE users SET firebase_uid = ?, avatar_url = ? WHERE id = ?",
                            (firebase_uid, next_avatar, row["id"]),
                        )
                        row = conn.execute("SELECT * FROM users WHERE id = ?", (row["id"],)).fetchone()

                if not row:
                    is_new = True
                    uid = f"usr_{secrets.token_hex(6)}"
                    base_handle = (email.split("@")[0] if email else display_name.lower().replace(" ", ""))
                    base_handle = "".join(ch for ch in base_handle if ch.isalnum() or ch in "._-")[:18] or "player"
                    handle = base_handle
                    suffix = 1
                    while conn.execute("SELECT 1 FROM users WHERE handle = ?", (handle,)).fetchone():
                        handle = f"{base_handle}{suffix}"
                        suffix += 1

                    conn.execute(
                        """
                        INSERT INTO users (
                            id, handle, firebase_uid, email, avatar_url, display_name,
                            house, favorite_sport, role, password_hash, points, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, 'Campus General', 'Cricket', 'student', '', ?, ?)
                        """,
                        (uid, handle, firebase_uid, email, avatar_url, display_name, STARTING_POINTS, now),
                    )
                    conn.execute(
                        """
                        INSERT INTO ledger (id, user_id, tx_type, amount, balance_after, note, actor_id, created_at)
                        VALUES (?, ?, 'WELCOME_BONUS', ?, ?, ?, 'system', ?)
                        """,
                        (
                            f"led_{secrets.token_hex(6)}",
                            uid,
                            STARTING_POINTS,
                            STARTING_POINTS,
                            "Welcome campus allocation (1,000 free pts)",
                            now,
                        ),
                    )
                    row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
                else:
                    if avatar_url and avatar_url != row["avatar_url"]:
                        conn.execute("UPDATE users SET avatar_url = ? WHERE id = ?", (avatar_url, row["id"]))
                        row = conn.execute("SELECT * FROM users WHERE id = ?", (row["id"],)).fetchone()
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.close()

        self._invalidate_public_cache()
        user = self._serialize_user(row)
        if is_new:
            self.broadcaster.publish("leaderboard_update", {"user_id": user["id"]})
        return {
            "user": user,
            "token": self.create_token(user["id"], user["role"], int(row["token_version"])),
            "is_new_user": is_new,
        }

    def login_firebase_operator(
        self,
        firebase_uid: str,
        email: str,
        display_name: str,
        avatar_url: str = "",
        email_verified: bool = True,
    ) -> dict[str, Any]:
        """Sign in the authorized operator strictly via verified Google email."""
        email = (email or "").strip().lower()
        allowed_email = (self.settings.operator_email or "").strip().lower()
        if not email or not email_verified:
            raise PermissionError("A verified Google email address is required to access the admin panel.")
        if not allowed_email or email != allowed_email:
            raise PermissionError("This Google account is not authorized to access the admin panel.")

        avatar_url = avatar_url.strip() if avatar_url and avatar_url.strip().lower().startswith("https://") else ""
        display_name = (display_name or "Tournament Desk").strip()[:60]
        now = utc_now()

        with self.db_lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                row = conn.execute(
                    "SELECT * FROM users WHERE firebase_uid = ? AND role = 'operator'",
                    (firebase_uid,),
                ).fetchone()
                if not row:
                    row = conn.execute(
                        "SELECT * FROM users WHERE role = 'operator' ORDER BY created_at ASC LIMIT 1"
                    ).fetchone()
                if row:
                    conn.execute(
                        """
                        UPDATE users
                        SET firebase_uid = ?, email = ?, avatar_url = ?, display_name = ?
                        WHERE id = ?
                        """,
                        (firebase_uid, email, avatar_url, display_name, row["id"]),
                    )
                    row = conn.execute("SELECT * FROM users WHERE id = ?", (row["id"],)).fetchone()
                else:
                    op_id = "usr_operator_1"
                    conn.execute(
                        """
                        INSERT INTO users (
                            id, handle, firebase_uid, email, avatar_url, display_name,
                            house, favorite_sport, role, password_hash, points, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, 'Sports Council', 'Cricket', 'operator', '', ?, ?)
                        """,
                        (op_id, self.settings.operator_handle, firebase_uid, email, avatar_url, display_name, STARTING_POINTS, now),
                    )
                    row = conn.execute("SELECT * FROM users WHERE id = ?", (op_id,)).fetchone()
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.close()

        user = self._serialize_user(row)
        return {
            "user": user,
            "token": self.create_token(user["id"], user["role"], int(row["token_version"])),
        }

    def get_user(self, user_id: str) -> dict[str, Any] | None:
        with self.db_lock:
            conn = self._connect()
            try:
                row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
            finally:
                conn.close()
        return self._serialize_user(row) if row else None

    def update_preferences(
        self,
        user_id: str,
        favorite_sport: str,
        house: str | None = None,
        display_name: str | None = None,
    ) -> dict[str, Any]:
        if favorite_sport not in SUPPORTED_SPORTS:
            raise ValueError("Unsupported sport.")
        with self.db_lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                cur = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
                if not cur:
                    raise KeyError("User not found.")
                new_house = (house.strip()[:60]) if (house is not None and house.strip()) else cur["house"]
                new_name = (
                    (display_name.strip()[:60]) if (display_name is not None and display_name.strip()) else cur["display_name"]
                )
                conn.execute(
                    "UPDATE users SET favorite_sport = ?, house = ?, display_name = ? WHERE id = ?",
                    (favorite_sport, new_house, new_name, user_id),
                )
                row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.close()
        self._invalidate_public_cache()
        self.broadcaster.publish("leaderboard_update", {"user_id": user_id})
        return self._serialize_user(row)

    @staticmethod
    def _compute_next_upcoming_ts(matches: list[dict[str, Any]]) -> float | None:
        earliest: float | None = None
        for m in matches:
            if m.get("status") == "UPCOMING" and m.get("scheduled_at"):
                dt = _parse_iso_datetime(m["scheduled_at"])
                if dt is not None:
                    ts = dt.timestamp()
                    if earliest is None or ts < earliest:
                        earliest = ts
        return earliest

    def get_state_snapshot(self, current_user_id: str | None = None, include_operator: bool = False) -> dict[str, Any]:
        now_dt = datetime.now(timezone.utc).replace(microsecond=0)
        now_ts = now_dt.timestamp()
        with self.db_lock:
            cached = self._public_cache
            if cached is not None:
                next_ts = cached.get("next_upcoming_ts")
                if next_ts is not None and now_ts >= next_ts:
                    self._invalidate_public_cache()
                    cached = None

            if cached is None:
                conn = self._connect()
                try:
                    self._sync_due_matches_in_conn(conn, now_dt=now_dt)
                    matches = [
                        self._serialize_match(r, now_dt=now_dt)
                        for r in conn.execute(
                            """
                            SELECT * FROM matches
                            ORDER BY CASE status WHEN 'LIVE' THEN 0 WHEN 'UPCOMING' THEN 1 ELSE 2 END,
                                     CASE WHEN status = 'UPCOMING' AND scheduled_at != '' THEN scheduled_at ELSE '' END ASC,
                                     updated_at DESC
                            """
                        ).fetchall()
                    ]
                    counts_rows = conn.execute(
                        """
                        SELECT market_id, side, COUNT(*) AS cnt
                        FROM predictions
                        GROUP BY market_id, side
                        """
                    ).fetchall()
                    counts_map: dict[str, dict[str, int]] = {}
                    for r in counts_rows:
                        counts_map.setdefault(r["market_id"], {})[r["side"]] = int(r["cnt"])

                    markets = [
                        self._serialize_market(r, counts_map.get(r["id"], {}))
                        for r in conn.execute(
                            """
                            SELECT * FROM markets
                            ORDER BY CASE status WHEN 'OPEN' THEN 0 WHEN 'LOCKED' THEN 1 WHEN 'SETTLED' THEN 2 ELSE 3 END,
                                     updated_at DESC
                            """
                        ).fetchall()
                    ]
                    settled_rows = conn.execute(
                        """
                        SELECT user_id, COUNT(*) AS cnt
                        FROM predictions
                        WHERE status IN ('WON', 'LOST')
                        GROUP BY user_id
                        """
                    ).fetchall()
                    settled_map = {r["user_id"]: int(r["cnt"]) for r in settled_rows}

                    leaderboard_rows = conn.execute(
                        """
                        SELECT * FROM users
                        WHERE role = 'student' AND is_test_user = 0
                        ORDER BY points DESC, wins_count DESC, created_at ASC
                        LIMIT 30
                        """
                    ).fetchall()
                    leaderboard = [
                        self._serialize_public_user(r, settled_map.get(r["id"], 0))
                        for r in leaderboard_rows
                    ]
                    house_rows = conn.execute(
                        """
                        SELECT house, ROUND(SUM(points), 2) AS points, COUNT(*) AS count
                        FROM users
                        WHERE role = 'student' AND is_test_user = 0
                        GROUP BY house
                        ORDER BY points DESC, count DESC, house ASC
                        """
                    ).fetchall()
                    house_standings = [
                        {
                            "house": r["house"],
                            "points": round_pts(r["points"] or 0.0),
                            "count": int(r["count"]),
                        }
                        for r in house_rows
                    ]
                    cached = {
                        "matches": matches,
                        "markets": markets,
                        "leaderboard": leaderboard,
                        "house_standings": house_standings,
                        "settled_map": settled_map,
                        "next_upcoming_ts": self._compute_next_upcoming_ts(matches),
                    }
                    self._public_cache = cached
                finally:
                    conn.close()
            else:
                matches = cached["matches"]
                markets = cached["markets"]
                leaderboard = cached["leaderboard"]
                house_standings = cached["house_standings"]
                settled_map = cached["settled_map"]

            user_data = None
            user_rank: int | None = None
            user_predictions: list[dict[str, Any]] = []
            user_ledger: list[dict[str, Any]] = []
            operator_data: dict[str, Any] | None = None

            if current_user_id:
                conn = self._connect()
                try:
                    urow = conn.execute("SELECT * FROM users WHERE id = ?", (current_user_id,)).fetchone()
                    if urow:
                        user_data = self._serialize_user(urow, settled_map.get(urow["id"], 0))
                        if urow["role"] == "student" and not urow["is_test_user"]:
                            rank_row = conn.execute(
                                """
                                SELECT 1 + COUNT(*) AS rk
                                FROM users
                                WHERE role = 'student' AND is_test_user = 0
                                  AND (
                                    points > ?
                                    OR (points = ? AND wins_count > ?)
                                    OR (points = ? AND wins_count = ? AND created_at < ?)
                                  )
                                """,
                                (
                                    urow["points"],
                                    urow["points"],
                                    urow["wins_count"],
                                    urow["points"],
                                    urow["wins_count"],
                                    urow["created_at"],
                                ),
                            ).fetchone()
                            user_rank = int(rank_row["rk"]) if rank_row else None
                        market_by_id = {m["id"]: m for m in markets}
                        match_by_id = {m["id"]: m for m in matches}
                        pred_rows = conn.execute(
                            """
                            SELECT p.*, m.question, m.sport, m.status AS market_status,
                                   m.yes_pool, m.no_pool, m.outcome, m.options_json
                            FROM predictions p
                            JOIN markets m ON m.id = p.market_id
                            WHERE p.user_id = ?
                            ORDER BY p.locked_at DESC
                            """,
                            (current_user_id,),
                        ).fetchall()
                        for p in pred_rows:
                            try:
                                m_opts = json.loads(p["options_json"] or '["YES", "NO"]')
                            except json.JSONDecodeError:
                                m_opts = ["YES", "NO"]
                            mkt = market_by_id.get(p["market_id"])
                            mtc = match_by_id.get(mkt["match_id"]) if mkt and mkt.get("match_id") else None
                            user_predictions.append(
                                {
                                    "id": p["id"],
                                    "market_id": p["market_id"],
                                    "match_id": mkt["match_id"] if mkt else None,
                                    "question": p["question"],
                                    "sport": p["sport"],
                                    "context_note": mkt["context_note"] if mkt else "",
                                    "settlement_note": mkt["settlement_note"] if mkt else "",
                                    "market_status": p["market_status"],
                                    "market_outcome": p["outcome"],
                                    "is_binary_yes_no": [o.upper() for o in m_opts] == ["YES", "NO"],
                                    "yes_pool": round_pts(p["yes_pool"]),
                                    "no_pool": round_pts(p["no_pool"]),
                                    "total_pool": mkt["total_pool"] if mkt else round_pts(p["yes_pool"] + p["no_pool"]),
                                    "options": mkt["options"] if mkt else [],
                                    "match": {
                                        "id": mtc["id"],
                                        "title": mtc["title"],
                                        "team_a": mtc["team_a"],
                                        "team_b": mtc["team_b"],
                                        "venue": mtc["venue"],
                                        "status": mtc["status"],
                                        "scheduled_at": mtc["scheduled_at"],
                                    } if mtc else None,
                                    "side": p["side"],
                                    "stake": round_pts(p["stake"]),
                                    "status": p["status"],
                                    "payout": round_pts(p["payout"]),
                                    "net_profit": round_pts(p["net_profit"]),
                                    "locked_at": p["locked_at"],
                                    "settled_at": p["settled_at"],
                                }
                            )
                        pred_by_id = {p["id"]: p for p in user_predictions}
                        led_rows = conn.execute(
                            "SELECT * FROM ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT 60",
                            (current_user_id,),
                        ).fetchall()
                        for r in led_rows:
                            entry = dict(r)
                            entry["balance_before"] = round_pts(float(r["balance_after"]) - float(r["amount"]))
                            mkt = market_by_id.get(r["market_id"]) if r["market_id"] else None
                            pred = pred_by_id.get(r["prediction_id"]) if r["prediction_id"] else None
                            mtc = match_by_id.get(mkt["match_id"]) if mkt and mkt.get("match_id") else None
                            entry["market"] = {
                                "id": mkt["id"],
                                "sport": mkt["sport"],
                                "question": mkt["question"],
                                "context_note": mkt["context_note"],
                                "status": mkt["status"],
                                "outcome": mkt["outcome"],
                                "settlement_note": mkt["settlement_note"],
                                "total_pool": mkt["total_pool"],
                                "options": mkt["options"],
                            } if mkt else None
                            entry["prediction"] = {
                                "id": pred["id"],
                                "side": pred["side"],
                                "stake": pred["stake"],
                                "status": pred["status"],
                                "payout": pred["payout"],
                                "net_profit": pred["net_profit"],
                                "locked_at": pred["locked_at"],
                                "settled_at": pred["settled_at"],
                            } if pred else None
                            entry["match"] = {
                                "id": mtc["id"],
                                "title": mtc["title"],
                                "team_a": mtc["team_a"],
                                "team_b": mtc["team_b"],
                                "venue": mtc["venue"],
                                "status": mtc["status"],
                                "scheduled_at": mtc["scheduled_at"],
                            } if mtc else None
                            user_ledger.append(entry)

                        if include_operator and urow["role"] == "operator":
                            all_users = [
                                self._serialize_user(r)
                                for r in conn.execute("SELECT * FROM users ORDER BY role DESC, points DESC").fetchall()
                            ]
                            all_preds = [
                                dict(r)
                                for r in conn.execute(
                                    """
                                    SELECT p.*, u.display_name, u.handle, u.is_test_user, m.question, m.sport
                                    FROM predictions p
                                    JOIN users u ON u.id = p.user_id
                                    JOIN markets m ON m.id = p.market_id
                                    ORDER BY p.locked_at DESC
                                    LIMIT 120
                                    """
                                ).fetchall()
                            ]
                            audits = [
                                dict(r)
                                for r in conn.execute(
                                    "SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 60"
                                ).fetchall()
                            ]
                            operator_data = {
                                "users": all_users,
                                "predictions": all_preds,
                                "audit_logs": audits,
                            }
                finally:
                    conn.close()

        result: dict[str, Any] = {
            "sports": SUPPORTED_SPORTS,
            "matches": matches,
            "markets": markets,
            "leaderboard": leaderboard,
            "house_standings": house_standings,
            "user": user_data,
            "user_rank": user_rank,
            "user_predictions": user_predictions,
            "user_ledger": user_ledger,
            "server_time": utc_now(),
        }
        if include_operator:
            result["operator"] = operator_data
        return result

    @staticmethod
    def _market_counts(conn: sqlite3.Connection, market_id: str) -> dict[str, int]:
        rows = conn.execute(
            "SELECT side, COUNT(*) AS cnt FROM predictions WHERE market_id = ? GROUP BY side",
            (market_id,),
        ).fetchall()
        return {r["side"]: int(r["cnt"]) for r in rows}

    def place_prediction(self, user_id: str, market_id: str, side: str, stake_raw: float | int) -> dict[str, Any]:
        raw_side = (side or "").strip()
        if not raw_side:
            raise ValueError("Prediction choice is required.")
        try:
            stake = round_pts(float(stake_raw))
        except (TypeError, ValueError) as exc:
            raise ValueError("Invalid stake amount.") from exc
        if not math.isfinite(stake) or stake < MIN_STAKE:
            raise ValueError(f"Minimum stake is {int(MIN_STAKE)} points.")

        pred_id = f"prd_{secrets.token_hex(6)}"
        now = utc_now()

        with self.db_lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                user = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
                if not user:
                    raise KeyError("User not found.")
                if user["role"] != "student":
                    raise PermissionError("Only student accounts can place predictions.")
                market = conn.execute("SELECT * FROM markets WHERE id = ?", (market_id,)).fetchone()
                if not market:
                    raise KeyError("Market not found.")
                if market["status"] != "OPEN":
                    raise ValueError(f"Market is {market['status']} and no longer accepts new predictions.")
                if round_pts(user["points"]) < stake:
                    raise ValueError("Insufficient campus points for this stake.")

                opt_labels = json.loads(market["options_json"] or '["YES", "NO"]')
                matched_side = next((o for o in opt_labels if o.lower() == raw_side.lower()), None)
                if not matched_side:
                    raise ValueError(f"Invalid option '{raw_side}'. Valid options: {', '.join(opt_labels)}.")

                pools = json.loads(market["pools_json"] or "{}")
                if not pools and opt_labels == ["YES", "NO"]:
                    pools = {"YES": round_pts(market["yes_pool"]), "NO": round_pts(market["no_pool"])}
                for o in opt_labels:
                    pools.setdefault(o, 0.0)
                pools[matched_side] = round_pts(pools[matched_side] + stake)

                new_balance = round_pts(user["points"] - stake)
                new_yes = round_pts(pools.get("YES", pools.get(opt_labels[0], 0.0)))
                new_no = round_pts(pools.get("NO", pools.get(opt_labels[1], 0.0) if len(opt_labels) > 1 else 0.0))

                conn.execute(
                    """
                    UPDATE users
                    SET points = ?, total_staked = ?, predictions_count = predictions_count + 1
                    WHERE id = ?
                    """,
                    (new_balance, round_pts(user["total_staked"] + stake), user_id),
                )
                conn.execute(
                    "UPDATE markets SET yes_pool = ?, no_pool = ?, pools_json = ?, updated_at = ? WHERE id = ?",
                    (new_yes, new_no, json.dumps(pools), now, market_id),
                )
                conn.execute(
                    """
                    INSERT INTO predictions (
                        id, market_id, user_id, side, stake, status,
                        payout, net_profit, prev_streak, prev_best_streak, locked_at
                    ) VALUES (?, ?, ?, ?, ?, 'LOCKED', 0.0, 0.0, ?, ?, ?)
                    """,
                    (pred_id, market_id, user_id, matched_side, stake, user["current_streak"], user["best_streak"], now),
                )
                conn.execute(
                    """
                    INSERT INTO ledger (
                        id, user_id, market_id, prediction_id, tx_type, amount, balance_after, note, actor_id, created_at
                    ) VALUES (?, ?, ?, ?, 'PREDICTION_STAKE', ?, ?, ?, ?, ?)
                    """,
                    (
                        f"led_{secrets.token_hex(6)}",
                        user_id,
                        market_id,
                        pred_id,
                        -stake,
                        new_balance,
                        f"Locked {matched_side} prediction: {market['question'][:60]}",
                        user_id,
                        now,
                    ),
                )
                pred_row = conn.execute("SELECT * FROM predictions WHERE id = ?", (pred_id,)).fetchone()
                market_row = conn.execute("SELECT * FROM markets WHERE id = ?", (market_id,)).fetchone()
                user_row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
                m_counts = self._market_counts(conn, market_id)
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.close()

        self._invalidate_public_cache()
        serialized_market = self._serialize_market(market_row, m_counts)
        self.broadcaster.publish(
            "market_update",
            {"market_id": market_id, "user_id": user_id, "market": serialized_market},
        )
        return {
            "prediction": dict(pred_row),
            "market": serialized_market,
            "user": self._serialize_user(user_row),
        }

    def _require_operator(self, conn: sqlite3.Connection, actor_id: str) -> sqlite3.Row:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (actor_id,)).fetchone()
        if not row or row["role"] != "operator":
            raise PermissionError("Operator privileges required.")
        return row

    def create_match(self, actor_id: str, data: dict[str, Any]) -> dict[str, Any]:
        sport = data.get("sport", "")
        if sport not in SUPPORTED_SPORTS:
            raise ValueError("Unsupported sport.")
        title = (data.get("title") or "").strip()
        team_a = (data.get("team_a") or "").strip()
        team_b = (data.get("team_b") or "").strip()
        if not title or not team_a or not team_b:
            raise ValueError("Title, Team A, and Team B are required.")

        raw_sched = str(data.get("scheduled_at") or "").strip()
        scheduled_at = ""
        if raw_sched:
            parsed_sched = _parse_iso_datetime(raw_sched)
            if parsed_sched is None:
                raise ValueError("Invalid scheduled date/time format.")
            scheduled_at = parsed_sched.isoformat()

        raw_status = _normalize_match_status(data.get("status") or "UPCOMING")
        if raw_status not in ALLOWED_MATCH_STATUSES:
            raise ValueError("Invalid match status.")

        now_dt = datetime.now(timezone.utc).replace(microsecond=0)
        now = now_dt.isoformat()
        status = _resolve_match_status(raw_status, scheduled_at, now_dt=now_dt)
        ended_at = now if status == "PAST" else ""

        mid = f"mat_{secrets.token_hex(6)}"

        with self.db_lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                self._require_operator(conn, actor_id)
                conn.execute(
                    """
                    INSERT INTO matches (
                        id, sport, title, team_a, team_b, status,
                        venue, scheduled_at, ended_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        mid,
                        sport,
                        title,
                        team_a,
                        team_b,
                        status,
                        str(data.get("venue", "")).strip(),
                        scheduled_at,
                        ended_at,
                        now,
                    ),
                )
                self._log_audit(
                    conn,
                    actor_id,
                    "CREATE_MATCH",
                    "match",
                    mid,
                    {"title": title, "sport": sport, "status": status, "scheduled_at": scheduled_at},
                )
                row = conn.execute("SELECT * FROM matches WHERE id = ?", (mid,)).fetchone()
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.close()

        self._invalidate_public_cache()
        match = self._serialize_match(row, now_dt=now_dt)
        self.broadcaster.publish("match_update", {"match_id": mid, "match": match})
        return match

    def update_match(self, actor_id: str, match_id: str, data: dict[str, Any]) -> dict[str, Any]:
        now_dt = datetime.now(timezone.utc).replace(microsecond=0)
        now = now_dt.isoformat()
        with self.db_lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                self._require_operator(conn, actor_id)
                existing = conn.execute("SELECT * FROM matches WHERE id = ?", (match_id,)).fetchone()
                if not existing:
                    raise KeyError("Match not found.")

                sport = data.get("sport", existing["sport"])
                if sport not in SUPPORTED_SPORTS:
                    raise ValueError("Unsupported sport.")

                if "scheduled_at" in data and data["scheduled_at"] is not None:
                    raw_sched = str(data["scheduled_at"]).strip()
                    if raw_sched:
                        parsed_sched = _parse_iso_datetime(raw_sched)
                        if parsed_sched is None:
                            raise ValueError("Invalid scheduled date/time format.")
                        scheduled_at = parsed_sched.isoformat()
                    else:
                        scheduled_at = ""
                else:
                    scheduled_at = existing["scheduled_at"] or ""

                if "status" in data and data["status"] is not None:
                    requested_status = _normalize_match_status(data["status"])
                    if requested_status not in ALLOWED_MATCH_STATUSES:
                        raise ValueError("Invalid match status.")
                else:
                    requested_status = _normalize_match_status(existing["status"])

                status = _resolve_match_status(requested_status, scheduled_at, now_dt=now_dt)
                if status == "PAST":
                    ended_at = existing["ended_at"] or now
                else:
                    ended_at = ""

                new_title = str(data["title"]).strip() if data.get("title") is not None else existing["title"]
                new_team_a = str(data["team_a"]).strip() if data.get("team_a") is not None else existing["team_a"]
                new_team_b = str(data["team_b"]).strip() if data.get("team_b") is not None else existing["team_b"]
                if not new_title or not new_team_a or not new_team_b:
                    raise ValueError("Title, Team A, and Team B cannot be empty.")

                new_venue = str(data["venue"]).strip() if data.get("venue") is not None else existing["venue"]

                conn.execute(
                    """
                    UPDATE matches
                    SET sport = ?, title = ?, team_a = ?, team_b = ?,
                        status = ?, venue = ?, scheduled_at = ?, ended_at = ?,
                        updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        sport,
                        new_title,
                        new_team_a,
                        new_team_b,
                        status,
                        new_venue,
                        scheduled_at,
                        ended_at,
                        now,
                        match_id,
                    ),
                )
                self._log_audit(
                    conn,
                    actor_id,
                    "END_MATCH" if status == "PAST" and existing["status"] != "PAST" else "UPDATE_MATCH",
                    "match",
                    match_id,
                    {"status": status, "scheduled_at": scheduled_at},
                )
                row = conn.execute("SELECT * FROM matches WHERE id = ?", (match_id,)).fetchone()
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.close()

        self._invalidate_public_cache()
        match = self._serialize_match(row, now_dt=now_dt)
        self.broadcaster.publish("match_update", {"match_id": match_id, "match": match})
        return match

    def end_match(self, actor_id: str, match_id: str) -> dict[str, Any]:
        return self.update_match(actor_id, match_id, {"status": "PAST"})

    def create_market(self, actor_id: str, data: dict[str, Any]) -> dict[str, Any]:
        sport = data.get("sport", "")
        if sport not in SUPPORTED_SPORTS:
            raise ValueError("Unsupported sport.")
        question = (data.get("question") or "").strip()
        if not question:
            raise ValueError("Market question is required.")
        options = self._normalize_options(data.get("options"))
        pools_init = {o: 0.0 for o in options}
        match_id = data.get("match_id") or None
        context_note = (data.get("context_note") or "").strip()
        mk_id = f"mkt_{secrets.token_hex(6)}"
        now = utc_now()

        with self.db_lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                self._require_operator(conn, actor_id)
                if match_id:
                    m_exists = conn.execute("SELECT id FROM matches WHERE id = ?", (match_id,)).fetchone()
                    if not m_exists:
                        raise KeyError("Linked match not found.")
                conn.execute(
                    """
                    INSERT INTO markets (
                        id, match_id, sport, question, context_note, options_json, pools_json, status,
                        created_by, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?, ?)
                    """,
                    (
                        mk_id,
                        match_id,
                        sport,
                        question,
                        context_note,
                        json.dumps(options),
                        json.dumps(pools_init),
                        actor_id,
                        now,
                        now,
                    ),
                )
                self._log_audit(
                    conn,
                    actor_id,
                    "CREATE_MARKET",
                    "market",
                    mk_id,
                    {"question": question, "sport": sport, "options": options},
                )
                row = conn.execute("SELECT * FROM markets WHERE id = ?", (mk_id,)).fetchone()
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.close()

        self._invalidate_public_cache()
        market = self._serialize_market(row)
        self.broadcaster.publish("market_update", {"market_id": mk_id, "market": market})
        return market

    def set_market_lock(self, actor_id: str, market_id: str, lock: bool) -> dict[str, Any]:
        now = utc_now()
        with self.db_lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                self._require_operator(conn, actor_id)
                market = conn.execute("SELECT * FROM markets WHERE id = ?", (market_id,)).fetchone()
                if not market:
                    raise KeyError("Market not found.")
                if market["status"] in ("SETTLED", "VOIDED"):
                    raise ValueError("Reverse settlement first before reopening or locking a settled market.")
                target_status = "LOCKED" if lock else "OPEN"
                conn.execute(
                    "UPDATE markets SET status = ?, updated_at = ? WHERE id = ?",
                    (target_status, now, market_id),
                )
                self._log_audit(
                    conn,
                    actor_id,
                    "LOCK_MARKET" if lock else "REOPEN_MARKET",
                    "market",
                    market_id,
                    {"from": market["status"], "to": target_status},
                )
                row = conn.execute("SELECT * FROM markets WHERE id = ?", (market_id,)).fetchone()
                m_counts = self._market_counts(conn, market_id)
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.close()

        self._invalidate_public_cache()
        market_payload = self._serialize_market(row, m_counts)
        self.broadcaster.publish("market_update", {"market_id": market_id, "market": market_payload})
        return market_payload

    def edit_market(
        self,
        actor_id: str,
        market_id: str,
        question: str,
        context_note: str,
        options: list[str] | None = None,
    ) -> dict[str, Any]:
        question = question.strip()
        if not question:
            raise ValueError("Question cannot be empty.")
        now = utc_now()
        with self.db_lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                self._require_operator(conn, actor_id)
                market = conn.execute("SELECT * FROM markets WHERE id = ?", (market_id,)).fetchone()
                if not market:
                    raise KeyError("Market not found.")
                if market["status"] in ("SETTLED", "VOIDED"):
                    raise ValueError("Cannot edit a settled or voided market. Reverse settlement first.")

                cur_opts = json.loads(market["options_json"] or '["YES", "NO"]')
                cur_pools = json.loads(market["pools_json"] or "{}")
                if not cur_pools and cur_opts == ["YES", "NO"]:
                    cur_pools = {"YES": round_pts(market["yes_pool"]), "NO": round_pts(market["no_pool"])}

                if options is not None:
                    new_opts = self._normalize_options(options)
                    new_opts_by_lower = {o.lower(): o for o in new_opts}
                    cur_pools_by_lower = {k.lower(): round_pts(v) for k, v in cur_pools.items()}

                    for old_opt in cur_opts:
                        old_pool = round_pts(cur_pools_by_lower.get(old_opt.lower(), 0.0))
                        if old_pool > 0 and old_opt.lower() not in new_opts_by_lower:
                            raise ValueError(f"Cannot remove '{old_opt}' because predictions are already locked on it.")

                    # Sync prediction side labels if only casing changed (e.g. "YES" -> "Yes")
                    for old_opt in cur_opts:
                        canonical_new = new_opts_by_lower.get(old_opt.lower())
                        if canonical_new and canonical_new != old_opt:
                            conn.execute(
                                "UPDATE predictions SET side = ? WHERE market_id = ? AND side = ?",
                                (canonical_new, market_id, old_opt),
                            )

                    new_pools = {opt: round_pts(cur_pools_by_lower.get(opt.lower(), 0.0)) for opt in new_opts}
                    new_yes = round_pts(new_pools.get(new_opts_by_lower.get("yes", new_opts[0]), new_pools[new_opts[0]]))
                    new_no = round_pts(new_pools.get(new_opts_by_lower.get("no", new_opts[1]), new_pools[new_opts[1]]))
                    conn.execute(
                        """
                        UPDATE markets
                        SET question = ?, context_note = ?, options_json = ?, pools_json = ?,
                            yes_pool = ?, no_pool = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (question, context_note.strip(), json.dumps(new_opts), json.dumps(new_pools), new_yes, new_no, now, market_id),
                    )
                else:
                    conn.execute(
                        "UPDATE markets SET question = ?, context_note = ?, updated_at = ? WHERE id = ?",
                        (question, context_note.strip(), now, market_id),
                    )
                self._log_audit(conn, actor_id, "EDIT_MARKET", "market", market_id, {"question": question})
                row = conn.execute("SELECT * FROM markets WHERE id = ?", (market_id,)).fetchone()
                m_counts = self._market_counts(conn, market_id)
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.close()
        self._invalidate_public_cache()
        market_payload = self._serialize_market(row, m_counts)
        self.broadcaster.publish("market_update", {"market_id": market_id, "market": market_payload})
        return market_payload

    @staticmethod
    def _recompute_user_streaks(conn: sqlite3.Connection, user_id: str) -> None:
        rows = conn.execute(
            """
            SELECT status FROM predictions
            WHERE user_id = ? AND status IN ('WON', 'LOST')
            ORDER BY settled_at ASC, locked_at ASC, id ASC
            """,
            (user_id,),
        ).fetchall()
        cur_streak = 0
        best_streak = 0
        for r in rows:
            if r["status"] == "WON":
                cur_streak += 1
                if cur_streak > best_streak:
                    best_streak = cur_streak
            else:
                cur_streak = 0
        conn.execute(
            "UPDATE users SET current_streak = ?, best_streak = ? WHERE id = ?",
            (cur_streak, best_streak, user_id),
        )

    def settle_market(self, actor_id: str, market_id: str, outcome: str, note: str = "") -> dict[str, Any]:
        raw_outcome = (outcome or "").strip()
        if not raw_outcome:
            raise ValueError("Settlement outcome is required.")

        batch_id = f"batch_{secrets.token_hex(6)}"
        now = utc_now()

        with self.db_lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                self._require_operator(conn, actor_id)
                market = conn.execute("SELECT * FROM markets WHERE id = ?", (market_id,)).fetchone()
                if not market:
                    raise KeyError("Market not found.")
                if market["status"] not in ("OPEN", "LOCKED"):
                    raise ValueError(f"Market is already {market['status']}. Reverse settlement first to re-settle.")

                opt_labels = json.loads(market["options_json"] or '["YES", "NO"]')
                if raw_outcome.upper() == "VOID":
                    outcome_val = "VOID"
                else:
                    outcome_val = next((o for o in opt_labels if o.lower() == raw_outcome.lower()), None)
                    if not outcome_val:
                        raise ValueError(f"Outcome must be VOID or one of: {', '.join(opt_labels)}.")

                preds = conn.execute(
                    "SELECT * FROM predictions WHERE market_id = ? AND status = 'LOCKED' ORDER BY locked_at ASC, id ASC",
                    (market_id,),
                ).fetchall()

                if outcome_val == "VOID":
                    settlement_mode = "VOID_REFUND"
                    settlement_note = note.strip() or "Market voided/abandoned — 1.0x stake refunded"
                    for p in preds:
                        stake = round_pts(p["stake"])
                        u = conn.execute("SELECT * FROM users WHERE id = ?", (p["user_id"],)).fetchone()
                        new_bal = round_pts(u["points"] + stake)
                        conn.execute("UPDATE users SET points = ? WHERE id = ?", (new_bal, p["user_id"]))
                        conn.execute(
                            "UPDATE predictions SET status = 'REFUNDED', payout = ?, net_profit = 0.0, settled_at = ? WHERE id = ?",
                            (stake, now, p["id"]),
                        )
                        conn.execute(
                            """
                            INSERT INTO ledger (
                                id, user_id, market_id, prediction_id, batch_id, tx_type,
                                amount, balance_after, note, actor_id, created_at
                            ) VALUES (?, ?, ?, ?, ?, 'VOID_REFUND', ?, ?, ?, ?, ?)
                            """,
                            (
                                f"led_{secrets.token_hex(6)}",
                                p["user_id"],
                                market_id,
                                p["id"],
                                batch_id,
                                stake,
                                new_bal,
                                settlement_note,
                                actor_id,
                                now,
                            ),
                        )
                    conn.execute(
                        """
                        UPDATE markets
                        SET status = 'VOIDED', outcome = 'VOID', settlement_batch_id = ?,
                            settlement_note = ?, settled_at = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (batch_id, settlement_note, now, now, market_id),
                    )
                else:
                    outcome_lower = outcome_val.lower()
                    total_win_pool = round_pts(sum(p["stake"] for p in preds if p["side"].lower() == outcome_lower))
                    total_lose_pool = round_pts(sum(p["stake"] for p in preds if p["side"].lower() != outcome_lower))
                    is_unopposed = (total_lose_pool == 0.0) or (total_win_pool == 0.0)

                    if is_unopposed and len(preds) > 0:
                        settlement_mode = "UNOPPOSED_REFUND"
                        default_msg = (
                            "1-sided pool (0 pts on other options) — 1.0x stake refunded"
                            if total_lose_pool == 0.0
                            else "Zero points on winning side — 1.0x stake refunded"
                        )
                        settlement_note = note.strip() or default_msg
                        for p in preds:
                            stake = round_pts(p["stake"])
                            u = conn.execute("SELECT * FROM users WHERE id = ?", (p["user_id"],)).fetchone()
                            new_bal = round_pts(u["points"] + stake)
                            conn.execute("UPDATE users SET points = ? WHERE id = ?", (new_bal, p["user_id"]))
                            conn.execute(
                                "UPDATE predictions SET status = 'REFUNDED', payout = ?, net_profit = 0.0, settled_at = ? WHERE id = ?",
                                (stake, now, p["id"]),
                            )
                            conn.execute(
                                """
                                INSERT INTO ledger (
                                    id, user_id, market_id, prediction_id, batch_id, tx_type,
                                    amount, balance_after, note, actor_id, created_at
                                ) VALUES (?, ?, ?, ?, ?, 'UNOPPOSED_REFUND', ?, ?, ?, ?, ?)
                                """,
                                (
                                    f"led_{secrets.token_hex(6)}",
                                    p["user_id"],
                                    market_id,
                                    p["id"],
                                    batch_id,
                                    stake,
                                    new_bal,
                                    settlement_note,
                                    actor_id,
                                    now,
                                ),
                            )
                    else:
                        settlement_mode = "MODEL_B_SPLIT"
                        settlement_note = note.strip() or f"Settled {outcome_val} · 100% losing pool split proportionally"

                        # Exact integer-cent proportional split (zero rounding dust)
                        win_cents = int(round(total_win_pool * 100))
                        lose_cents = int(round(total_lose_pool * 100))
                        payout_by_pred: dict[str, float] = {}
                        win_shares: list[tuple[int, int, str, int, int]] = []
                        profit_sum_c = 0
                        for idx, p in enumerate(preds):
                            if p["side"].lower() == outcome_lower:
                                stake_c = int(round(round_pts(p["stake"]) * 100))
                                numer = stake_c * lose_cents
                                base_profit_c = numer // win_cents
                                rem_numer = numer % win_cents
                                profit_sum_c += base_profit_c
                                win_shares.append((rem_numer, idx, p["id"], stake_c, base_profit_c))

                        leftover_c = lose_cents - profit_sum_c
                        win_shares.sort(key=lambda item: (-item[0], item[1]))
                        for rank, (_rem, _idx, pid, stake_c, base_profit_c) in enumerate(win_shares):
                            extra_c = 1 if rank < leftover_c else 0
                            payout_by_pred[pid] = round_pts((stake_c + base_profit_c + extra_c) / 100.0)

                        affected_users: set[str] = set()
                        for p in preds:
                            stake = round_pts(p["stake"])
                            affected_users.add(p["user_id"])
                            u = conn.execute("SELECT * FROM users WHERE id = ?", (p["user_id"],)).fetchone()
                            prev_streak = u["current_streak"]
                            prev_best = u["best_streak"]
                            if p["side"].lower() == outcome_lower:
                                payout = payout_by_pred[p["id"]]
                                net_profit = round_pts(payout - stake)
                                new_bal = round_pts(u["points"] + payout)
                                new_streak = prev_streak + 1
                                new_best = max(prev_best, new_streak)
                                conn.execute(
                                    """
                                    UPDATE users
                                    SET points = ?, total_won = ?, wins_count = wins_count + 1,
                                        current_streak = ?, best_streak = ?
                                    WHERE id = ?
                                    """,
                                    (new_bal, round_pts(u["total_won"] + payout), new_streak, new_best, p["user_id"]),
                                )
                                conn.execute(
                                    """
                                    UPDATE predictions
                                    SET status = 'WON', payout = ?, net_profit = ?,
                                        prev_streak = ?, prev_best_streak = ?, settled_at = ?
                                    WHERE id = ?
                                    """,
                                    (payout, net_profit, prev_streak, prev_best, now, p["id"]),
                                )
                                conn.execute(
                                    """
                                    INSERT INTO ledger (
                                        id, user_id, market_id, prediction_id, batch_id, tx_type,
                                        amount, balance_after, note, actor_id, created_at
                                    ) VALUES (?, ?, ?, ?, ?, 'SETTLEMENT_PAYOUT', ?, ?, ?, ?, ?)
                                    """,
                                    (
                                        f"led_{secrets.token_hex(6)}",
                                        p["user_id"],
                                        market_id,
                                        p["id"],
                                        batch_id,
                                        payout,
                                        new_bal,
                                        f"Won {outcome_val} ({round(payout / stake, 2)}x): {market['question'][:50]}",
                                        actor_id,
                                        now,
                                    ),
                                )
                            else:
                                conn.execute("UPDATE users SET current_streak = 0 WHERE id = ?", (p["user_id"],))
                                conn.execute(
                                    """
                                    UPDATE predictions
                                    SET status = 'LOST', payout = 0.0, net_profit = ?,
                                        prev_streak = ?, prev_best_streak = ?, settled_at = ?
                                    WHERE id = ?
                                    """,
                                    (-stake, prev_streak, prev_best, now, p["id"]),
                                )
                        for uid in affected_users:
                            self._recompute_user_streaks(conn, uid)

                    conn.execute(
                        """
                        UPDATE markets
                        SET status = 'SETTLED', outcome = ?, settlement_batch_id = ?,
                            settlement_note = ?, settled_at = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (outcome_val, batch_id, settlement_note, now, now, market_id),
                    )

                self._log_audit(
                    conn,
                    actor_id,
                    "SETTLE_MARKET",
                    "market",
                    market_id,
                    {
                        "outcome": outcome_val,
                        "mode": settlement_mode,
                        "batch_id": batch_id,
                        "predictions_count": len(preds),
                        "note": settlement_note,
                    },
                )
                row = conn.execute("SELECT * FROM markets WHERE id = ?", (market_id,)).fetchone()
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.close()

        self._invalidate_public_cache()
        self.broadcaster.publish(
            "market_update",
            {
                "market_id": market_id,
                "settled": True,
                "outcome": outcome_val,
                "question": row["question"],
            },
        )
        return self._serialize_market(row)

    def reverse_settlement(self, actor_id: str, market_id: str, reopen: bool = False, reason: str = "") -> dict[str, Any]:
        now = utc_now()
        reason = reason.strip() or "Operator reversed mistaken settlement"
        negative_balance_users: list[dict[str, Any]] = []
        with self.db_lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                self._require_operator(conn, actor_id)
                market = conn.execute("SELECT * FROM markets WHERE id = ?", (market_id,)).fetchone()
                if not market:
                    raise KeyError("Market not found.")
                if market["status"] not in ("SETTLED", "VOIDED"):
                    raise ValueError("Only SETTLED or VOIDED markets can be reversed.")

                batch_id = market["settlement_batch_id"]
                rolled_back_total = 0.0
                rolled_back_count = 0

                if batch_id:
                    payout_rows = conn.execute(
                        """
                        SELECT * FROM ledger
                        WHERE batch_id = ? AND tx_type IN ('SETTLEMENT_PAYOUT', 'UNOPPOSED_REFUND', 'VOID_REFUND')
                        ORDER BY created_at DESC, id DESC
                        """,
                        (batch_id,),
                    ).fetchall()
                    for lrow in payout_rows:
                        amount = round_pts(lrow["amount"])
                        u = conn.execute("SELECT * FROM users WHERE id = ?", (lrow["user_id"],)).fetchone()
                        if not u:
                            continue
                        new_bal = round_pts(u["points"] - amount)
                        if lrow["tx_type"] == "SETTLEMENT_PAYOUT":
                            new_won = max(0.0, round_pts(u["total_won"] - amount))
                            new_wins = max(0, u["wins_count"] - 1)
                        else:
                            new_won = round_pts(u["total_won"])
                            new_wins = u["wins_count"]

                        conn.execute(
                            "UPDATE users SET points = ?, total_won = ?, wins_count = ? WHERE id = ?",
                            (new_bal, new_won, new_wins, lrow["user_id"]),
                        )
                        if new_bal < 0:
                            negative_balance_users.append(
                                {
                                    "user_id": u["id"],
                                    "handle": u["handle"],
                                    "display_name": u["display_name"],
                                    "balance": new_bal,
                                }
                            )
                        conn.execute(
                            """
                            INSERT INTO ledger (
                                id, user_id, market_id, prediction_id, batch_id, tx_type,
                                amount, balance_after, note, actor_id, created_at
                            ) VALUES (?, ?, ?, ?, ?, 'SETTLEMENT_ROLLBACK', ?, ?, ?, ?, ?)
                            """,
                            (
                                f"led_{secrets.token_hex(6)}",
                                lrow["user_id"],
                                market_id,
                                lrow["prediction_id"],
                                batch_id,
                                -amount,
                                new_bal,
                                f"Rollback ({reason}): {market['question'][:45]}",
                                actor_id,
                                now,
                            ),
                        )
                        rolled_back_total = round_pts(rolled_back_total + amount)
                        rolled_back_count += 1

                preds = conn.execute("SELECT user_id FROM predictions WHERE market_id = ?", (market_id,)).fetchall()
                affected_users = {p["user_id"] for p in preds}
                conn.execute(
                    """
                    UPDATE predictions
                    SET status = 'LOCKED', payout = 0.0, net_profit = 0.0, settled_at = NULL
                    WHERE market_id = ?
                    """,
                    (market_id,),
                )
                for uid in affected_users:
                    self._recompute_user_streaks(conn, uid)

                target_status = "OPEN" if reopen else "LOCKED"
                conn.execute(
                    """
                    UPDATE markets
                    SET status = ?, outcome = NULL, settlement_batch_id = NULL,
                        settlement_note = ?, settled_at = NULL, updated_at = ?
                    WHERE id = ?
                    """,
                    (target_status, f"Reversed ({reason})", now, market_id),
                )
                audit_details: dict[str, Any] = {
                    "previous_outcome": market["outcome"],
                    "batch_id": batch_id,
                    "reopened": reopen,
                    "rolled_back_count": rolled_back_count,
                    "rolled_back_total": rolled_back_total,
                    "reason": reason,
                }
                if negative_balance_users:
                    audit_details["warning"] = "One or more users entered a negative balance after rollback."
                    audit_details["negative_balance_users"] = negative_balance_users
                self._log_audit(conn, actor_id, "REVERSE_SETTLEMENT", "market", market_id, audit_details)
                row = conn.execute("SELECT * FROM markets WHERE id = ?", (market_id,)).fetchone()
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.close()

        self._invalidate_public_cache()
        self.broadcaster.publish("market_update", {"market_id": market_id, "reversed": True})
        return {
            "market": self._serialize_market(row),
            "negative_balance_users": negative_balance_users,
            "warnings": (
                [
                    f"{len(negative_balance_users)} user(s) now have a negative balance after rollback."
                ]
                if negative_balance_users
                else []
            ),
        }

    def adjust_user_balance(self, actor_id: str, target_user_id: str, delta_raw: float | int, reason: str) -> dict[str, Any]:
        try:
            delta = round_pts(float(delta_raw))
        except (TypeError, ValueError) as exc:
            raise ValueError("Invalid point adjustment.") from exc
        if not math.isfinite(delta) or delta == 0.0:
            raise ValueError("Adjustment amount must be non-zero.")
        reason = reason.strip()
        if not reason:
            raise ValueError("Audit reason is required for balance adjustments.")

        now = utc_now()
        with self.db_lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                self._require_operator(conn, actor_id)
                u = conn.execute("SELECT * FROM users WHERE id = ?", (target_user_id,)).fetchone()
                if not u:
                    raise KeyError("Target user not found.")
                new_bal = round_pts(u["points"] + delta)
                if new_bal < 0:
                    raise ValueError("Resulting balance cannot be negative.")
                conn.execute("UPDATE users SET points = ? WHERE id = ?", (new_bal, target_user_id))
                conn.execute(
                    """
                    INSERT INTO ledger (
                        id, user_id, tx_type, amount, balance_after, note, actor_id, created_at
                    ) VALUES (?, ?, 'OPERATOR_ADJUSTMENT', ?, ?, ?, ?, ?)
                    """,
                    (
                        f"led_{secrets.token_hex(6)}",
                        target_user_id,
                        delta,
                        new_bal,
                        f"Operator adjustment: {reason}",
                        actor_id,
                        now,
                    ),
                )
                self._log_audit(
                    conn,
                    actor_id,
                    "ADJUST_BALANCE",
                    "user",
                    target_user_id,
                    {"delta": delta, "new_balance": new_bal, "reason": reason},
                )
                updated = conn.execute("SELECT * FROM users WHERE id = ?", (target_user_id,)).fetchone()
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.close()

        self._invalidate_public_cache()
        self.broadcaster.publish("leaderboard_update", {"user_id": target_user_id})
        return self._serialize_user(updated)

    def set_user_test_status(self, actor_id: str, target_user_id: str, is_test_user: bool) -> dict[str, Any]:
        with self.db_lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                self._require_operator(conn, actor_id)
                u = conn.execute("SELECT * FROM users WHERE id = ?", (target_user_id,)).fetchone()
                if not u:
                    raise KeyError("Target user not found.")
                if u["role"] != "student":
                    raise ValueError("Only student accounts can be marked as test users.")
                flag = 1 if is_test_user else 0
                conn.execute("UPDATE users SET is_test_user = ? WHERE id = ?", (flag, target_user_id))
                self._log_audit(
                    conn,
                    actor_id,
                    "SET_TEST_USER",
                    "user",
                    target_user_id,
                    {"handle": u["handle"], "is_test_user": bool(flag)},
                )
                updated = conn.execute("SELECT * FROM users WHERE id = ?", (target_user_id,)).fetchone()
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.close()

        self._invalidate_public_cache()
        self.broadcaster.publish("leaderboard_update", {"user_id": target_user_id})
        return self._serialize_user(updated)

    def delete_user(self, actor_id: str, target_user_id: str) -> dict[str, Any]:
        now = utc_now()
        affected_markets: list[str] = []
        with self.db_lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                self._require_operator(conn, actor_id)
                if target_user_id == actor_id:
                    raise ValueError("You cannot delete your own operator account.")
                u = conn.execute("SELECT * FROM users WHERE id = ?", (target_user_id,)).fetchone()
                if not u:
                    raise KeyError("Target user not found.")
                if u["role"] == "operator":
                    raise ValueError("Operator accounts cannot be deleted.")

                pred_markets = conn.execute(
                    "SELECT DISTINCT market_id FROM predictions WHERE user_id = ?",
                    (target_user_id,),
                ).fetchall()
                affected_markets = [r["market_id"] for r in pred_markets]
                deleted_preds = conn.execute(
                    "SELECT COUNT(*) AS c FROM predictions WHERE user_id = ?",
                    (target_user_id,),
                ).fetchone()["c"]

                conn.execute("DELETE FROM users WHERE id = ?", (target_user_id,))

                for mid in affected_markets:
                    mrow = conn.execute("SELECT * FROM markets WHERE id = ?", (mid,)).fetchone()
                    if not mrow:
                        continue
                    try:
                        opt_labels = json.loads(mrow["options_json"] or '["YES", "NO"]')
                    except json.JSONDecodeError:
                        opt_labels = ["YES", "NO"]
                    sum_rows = conn.execute(
                        "SELECT side, SUM(stake) AS total FROM predictions WHERE market_id = ? GROUP BY side",
                        (mid,),
                    ).fetchall()
                    sum_by_lower = {r["side"].lower(): round_pts(r["total"] or 0.0) for r in sum_rows}
                    new_pools = {lbl: round_pts(sum_by_lower.get(lbl.lower(), 0.0)) for lbl in opt_labels}
                    opts_by_lower = {lbl.lower(): lbl for lbl in opt_labels}
                    new_yes = round_pts(new_pools.get(opts_by_lower.get("yes", opt_labels[0]), new_pools[opt_labels[0]]))
                    new_no = round_pts(
                        new_pools.get(
                            opts_by_lower.get("no", opt_labels[1] if len(opt_labels) > 1 else opt_labels[0]),
                            new_pools[opt_labels[1]] if len(opt_labels) > 1 else 0.0,
                        )
                    )
                    conn.execute(
                        "UPDATE markets SET yes_pool = ?, no_pool = ?, pools_json = ?, updated_at = ? WHERE id = ?",
                        (new_yes, new_no, json.dumps(new_pools), now, mid),
                    )

                self._log_audit(
                    conn,
                    actor_id,
                    "DELETE_USER",
                    "user",
                    target_user_id,
                    {
                        "handle": u["handle"],
                        "display_name": u["display_name"],
                        "is_test_user": bool(u["is_test_user"]),
                        "points": round_pts(u["points"]),
                        "deleted_predictions_count": int(deleted_preds),
                        "affected_markets": affected_markets,
                    },
                )
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.close()

        self._invalidate_public_cache()
        self.broadcaster.publish("leaderboard_update", {"deleted_user_id": target_user_id})
        for mid in affected_markets:
            self.broadcaster.publish("market_update", {"market_id": mid})
        return {
            "deleted_user_id": target_user_id,
            "affected_markets": affected_markets,
        }
