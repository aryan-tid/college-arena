#!/usr/bin/env bash
# =============================================================================
# CampusArena - Safe GitHub Update Script for GCP VM
# Repo: https://github.com/aryan-tid/college-arena
#
# Safely fetches the latest code from GitHub, backs up the SQLite database
# (using SQLite online backup + integrity check), .env, and Firebase keys,
# updates dependencies, restarts systemd, and rolls back automatically if
# the health check fails.
#
# Usage:
#   sudo bash scripts/update_gcp.sh
#   sudo bash scripts/update_gcp.sh --branch master --test
# =============================================================================

set -Eeuo pipefail

main() {
    local APP_DIR=""
    local BRANCH=""
    local SERVICE_NAME="${SERVICE_NAME:-campusarena}"
    local BACKUP_DIR="${BACKUP_DIR:-/var/backups/campusarena}"
    local KEEP_BACKUPS="${KEEP_BACKUPS:-14}"
    local FORCE_UPDATE="false"
    local STASH_LOCAL="false"
    local RUN_TESTS="false"

    while [[ $# -gt 0 ]]; do
        case "$1" in
            --dir)
                APP_DIR="$2"; shift 2 ;;
            --branch)
                BRANCH="$2"; shift 2 ;;
            --service)
                SERVICE_NAME="$2"; shift 2 ;;
            --backup-dir)
                BACKUP_DIR="$2"; shift 2 ;;
            --keep-backups)
                KEEP_BACKUPS="$2"; shift 2 ;;
            --force)
                FORCE_UPDATE="true"; shift ;;
            --stash)
                STASH_LOCAL="true"; shift ;;
            --test)
                RUN_TESTS="true"; shift ;;
            -h|--help)
                cat <<EOF
CampusArena Safe Updater

Options:
  --dir PATH           App directory (default: /opt/campusarena or current repo)
  --branch NAME        Git branch to pull (default: current checked-out branch)
  --service NAME       systemd service name (default: campusarena)
  --backup-dir PATH    Backup directory (default: /var/backups/campusarena)
  --keep-backups N     Number of recent backups to retain (default: 14)
  --force              Reinstall dependencies & restart even if already on latest commit
  --stash              Stash local modifications to tracked files before pulling
  --test               Run unit tests (tests/test_api.py) before restarting service
  -h, --help           Show this help message
EOF
                exit 0 ;;
            *)
                echo "Unknown option: $1" >&2
                exit 1 ;;
        esac
    done

    # --- Helpers ---
    log()  { printf "\033[1;34m[INFO]\033[0m %s\n" "$*"; }
    ok()   { printf "\033[1;32m[OK]\033[0m   %s\n" "$*"; }
    warn() { printf "\033[1;33m[WARN]\033[0m %s\n" "$*"; }
    err()  { printf "\033[1;31m[ERR]\033[0m  %s\n" "$*" >&2; }

    read_env_var() {
        local env_file="$1"
        local key="$2"
        local default_val="${3:-}"
        if [[ ! -f "$env_file" ]]; then
            printf "%s" "$default_val"
            return
        fi
        local line
        line="$(grep -E "^[[:space:]]*${key}=" "$env_file" | tail -n 1 || true)"
        if [[ -z "$line" ]]; then
            printf "%s" "$default_val"
            return
        fi
        local val="${line#*=}"
        val="${val%$'\r'}"
        # Strip matching surrounding single or double quotes
        if [[ "$val" =~ ^\"(.*)\"$ ]]; then
            val="${BASH_REMATCH[1]}"
        elif [[ "$val" =~ ^\'(.*)\'$ ]]; then
            val="${BASH_REMATCH[1]}"
        fi
        printf "%s" "$val"
    }

    backup_sqlite_db() {
        local src_db="$1"
        local dst_db="$2"
        local py_bin="$3"

        if command -v sqlite3 >/dev/null 2>&1; then
            sqlite3 "$src_db" ".timeout 10000" ".backup '$dst_db'"
            local check
            check="$(sqlite3 "$dst_db" "PRAGMA integrity_check;")"
            if [[ "$check" != "ok" ]]; then
                err "SQLite backup integrity check failed: $check"
                return 1
            fi
        elif [[ -x "$py_bin" ]]; then
            "$py_bin" - "$src_db" "$dst_db" <<'PY'
import sqlite3, sys
src_path, dst_path = sys.argv[1], sys.argv[2]
src = sqlite3.connect(src_path, timeout=10.0)
dst = sqlite3.connect(dst_path)
with dst:
    src.backup(dst)
res = dst.execute("PRAGMA integrity_check;").fetchone()[0]
dst.close()
src.close()
if res != "ok":
    raise SystemExit(f"Integrity check failed: {res}")
PY
        else
            err "Neither sqlite3 CLI nor Python interpreter found to safely back up $src_db."
            return 1
        fi
    }

    # --- 1. Resolve paths and permissions ---
    if [[ "$EUID" -ne 0 ]]; then
        err "Please run as root or with sudo: sudo bash $0"
        exit 1
    fi

    if [[ -z "$APP_DIR" ]]; then
        if [[ -d "/opt/campusarena/.git" ]]; then
            APP_DIR="/opt/campusarena"
        else
            local script_dir
            script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
            APP_DIR="$(cd "$script_dir/.." && pwd)"
        fi
    fi

    if [[ ! -d "$APP_DIR/.git" ]]; then
        err "No git repository found at $APP_DIR."
        exit 1
    fi

    git config --system --add safe.directory "$APP_DIR" >/dev/null 2>&1 || true
    cd "$APP_DIR"

    local APP_USER=""
    if systemctl cat "$SERVICE_NAME" >/dev/null 2>&1; then
        APP_USER="$(systemctl show -p User --value "$SERVICE_NAME" 2>/dev/null || true)"
    fi
    if [[ -z "$APP_USER" ]]; then
        APP_USER="$(stat -c '%U' "$APP_DIR" 2>/dev/null || echo "root")"
    fi

    if [[ -z "$BRANCH" ]]; then
        BRANCH="$(git rev-parse --abbrev-ref HEAD)"
        if [[ "$BRANCH" == "HEAD" ]]; then
            BRANCH="master"
        fi
    fi

    local ENV_FILE="$APP_DIR/.env"
    local APP_PORT
    APP_PORT="$(read_env_var "$ENV_FILE" "CAMPUS_ARENA_PORT" "8000")"

    local DB_RAW
    DB_RAW="$(read_env_var "$ENV_FILE" "CAMPUS_ARENA_DB_PATH" "./campusarena.db")"
    local DB_PATH
    if [[ "$DB_RAW" == /* ]]; then
        DB_PATH="$DB_RAW"
    else
        DB_PATH="$(realpath -m "$APP_DIR/$DB_RAW")"
    fi

    local SA_RAW
    SA_RAW="$(read_env_var "$ENV_FILE" "FIREBASE_SERVICE_ACCOUNT_PATH" "")"
    local SA_PATH=""
    if [[ -n "$SA_RAW" ]]; then
        if [[ "$SA_RAW" == /* ]]; then
            SA_PATH="$SA_RAW"
        else
            SA_PATH="$(realpath -m "$APP_DIR/$SA_RAW")"
        fi
    fi

    local PY_BIN="$APP_DIR/.venv/bin/python"
    local PIP_BIN="$APP_DIR/.venv/bin/pip"

    # --- 2. Pre-flight Git checks (before stopping service) ---
    log "Checking repository at $APP_DIR (branch: $BRANCH)..."
    local DIRTY_TRACKED
    DIRTY_TRACKED="$(git status --porcelain --untracked-files=no)"
    if [[ -n "$DIRTY_TRACKED" ]]; then
        if [[ "$STASH_LOCAL" == "true" ]]; then
            warn "Stashing local changes to tracked files..."
            git stash push -m "pre-update-stash-$(date +%Y%m%d_%H%M%S)"
        else
            err "Local tracked files have uncommitted changes:"
            echo "$DIRTY_TRACKED" >&2
            err "Commit/discard them or re-run with --stash to continue safely."
            exit 1
        fi
    fi

    log "Fetching latest commits from GitHub (origin/$BRANCH)..."
    git fetch origin "$BRANCH"

    local OLD_COMMIT REMOTE_COMMIT
    OLD_COMMIT="$(git rev-parse HEAD)"
    REMOTE_COMMIT="$(git rev-parse "origin/$BRANCH")"

    if [[ "$OLD_COMMIT" == "$REMOTE_COMMIT" ]] && [[ "$FORCE_UPDATE" != "true" ]]; then
        ok "Already up to date at commit ${OLD_COMMIT:0:7}. Nothing to update."
        exit 0
    fi

    # --- 3. Stop service cleanly & back up all persistent data ---
    local SERVICE_EXISTS="false"
    local WAS_ACTIVE="false"
    if systemctl list-unit-files "${SERVICE_NAME}.service" >/dev/null 2>&1 && systemctl cat "$SERVICE_NAME" >/dev/null 2>&1; then
        SERVICE_EXISTS="true"
        if systemctl is-active --quiet "$SERVICE_NAME"; then
            WAS_ACTIVE="true"
            log "Stopping '$SERVICE_NAME' cleanly so SQLite flushes WAL..."
            systemctl stop "$SERVICE_NAME"
        fi
    fi

    local TIMESTAMP SNAPSHOT_DIR
    TIMESTAMP="$(date +%Y%m%d_%H%M%S)"
    SNAPSHOT_DIR="${BACKUP_DIR}/pre-update-${TIMESTAMP}"
    mkdir -p "$SNAPSHOT_DIR"
    chmod 750 "$BACKUP_DIR" "$SNAPSHOT_DIR"

    echo "$OLD_COMMIT" >"$SNAPSHOT_DIR/git_commit.txt"

    local BACKUP_DB=""
    if [[ -f "$DB_PATH" ]]; then
        BACKUP_DB="$SNAPSHOT_DIR/$(basename "$DB_PATH")"
        log "Backing up SQLite database ($DB_PATH) -> $BACKUP_DB..."
        if ! backup_sqlite_db "$DB_PATH" "$BACKUP_DB" "$PY_BIN"; then
            err "Database backup failed! Aborting update."
            if [[ "$WAS_ACTIVE" == "true" ]]; then
                systemctl start "$SERVICE_NAME" || true
            fi
            exit 1
        fi
        chmod 600 "$BACKUP_DB"
        ok "Database backup verified (PRAGMA integrity_check = ok)."
    else
        warn "SQLite database not found at $DB_PATH (fresh database will be created on start)."
    fi

    if [[ -f "$ENV_FILE" ]]; then
        cp -p "$ENV_FILE" "$SNAPSHOT_DIR/.env"
        chmod 600 "$SNAPSHOT_DIR/.env"
    fi
    if [[ -n "$SA_PATH" ]] && [[ -f "$SA_PATH" ]]; then
        cp -p "$SA_PATH" "$SNAPSHOT_DIR/$(basename "$SA_PATH")"
        chmod 600 "$SNAPSHOT_DIR/$(basename "$SA_PATH")"
    fi
    for extra_json in "$APP_DIR"/firebase-service-account*.json "$APP_DIR"/service-account*.json; do
        if [[ -f "$extra_json" ]]; then
            cp -p "$extra_json" "$SNAPSHOT_DIR/$(basename "$extra_json")"
            chmod 600 "$SNAPSHOT_DIR/$(basename "$extra_json")"
        fi
    done
    ok "Config and secrets backed up to $SNAPSHOT_DIR."

    # --- Rollback helper ---
    rollback() {
        warn "Rolling back to commit ${OLD_COMMIT:0:7}..."
        git reset --hard "$OLD_COMMIT"
        if [[ -n "$BACKUP_DB" ]] && [[ -f "$BACKUP_DB" ]]; then
            warn "Restoring SQLite database from backup..."
            rm -f "${DB_PATH}-wal" "${DB_PATH}-shm"
            cp -p "$BACKUP_DB" "$DB_PATH"
            chown "$APP_USER:$APP_USER" "$DB_PATH"
        fi
        if [[ -x "$PIP_BIN" ]]; then
            "$PIP_BIN" install --quiet -r "$APP_DIR/requirements.txt" || true
        fi
        chown -R "$APP_USER:$APP_USER" "$APP_DIR"
        if [[ "$SERVICE_EXISTS" == "true" ]]; then
            systemctl start "$SERVICE_NAME" || true
        fi
    }

    # --- 4. Apply code update ---
    if [[ "$OLD_COMMIT" != "$REMOTE_COMMIT" ]]; then
        log "Updating code from ${OLD_COMMIT:0:7} -> ${REMOTE_COMMIT:0:7}..."
        if ! git merge --ff-only "origin/$BRANCH"; then
            err "Fast-forward merge failed (local history diverged from origin/$BRANCH)."
            rollback
            exit 1
        fi
    fi

    # --- 5. Update Python dependencies ---
    if [[ ! -d "$APP_DIR/.venv" ]]; then
        log "Creating missing Python virtualenv..."
        python3 -m venv "$APP_DIR/.venv"
    fi

    if [[ "$FORCE_UPDATE" == "true" ]] || ! git diff --quiet "$OLD_COMMIT" HEAD -- requirements.txt 2>/dev/null; then
        log "Installing/updating Python dependencies from requirements.txt..."
        if ! "$PIP_BIN" install --quiet -r "$APP_DIR/requirements.txt"; then
            err "pip install failed."
            rollback
            exit 1
        fi
    else
        log "requirements.txt unchanged; skipping pip install."
    fi

    # --- 6. Optional test suite ---
    if [[ "$RUN_TESTS" == "true" ]] && [[ -f "$APP_DIR/tests/test_api.py" ]]; then
        log "Running unit test suite (tests/test_api.py)..."
        if ! "$PY_BIN" -m unittest tests/test_api.py -v; then
            err "Unit tests failed!"
            rollback
            exit 1
        fi
        ok "All unit tests passed."
    fi

    # Ensure scripts remain executable and ownership is intact
    chmod +x "$APP_DIR/scripts/"*.sh 2>/dev/null || true
    chown -R "$APP_USER:$APP_USER" "$APP_DIR"
    if [[ -d "$(dirname "$DB_PATH")" ]]; then
        chown "$APP_USER:$APP_USER" "$(dirname "$DB_PATH")"
        if [[ -f "$DB_PATH" ]]; then
            chown "$APP_USER:$APP_USER" "$DB_PATH"*
        fi
    fi

    # --- 7. Verify data files were preserved ---
    if [[ -n "$BACKUP_DB" ]] && [[ ! -f "$DB_PATH" ]]; then
        err "Database file disappeared during update! Restoring from backup..."
        rollback
        exit 1
    fi

    # --- 8. Restart service and verify health ---
    if [[ "$SERVICE_EXISTS" == "true" ]]; then
        log "Starting '$SERVICE_NAME'..."
        systemctl start "$SERVICE_NAME"

        log "Checking /api/health on 127.0.0.1:${APP_PORT}..."
        local healthy="false"
        for _ in $(seq 1 20); do
            if curl -fsS "http://127.0.0.1:${APP_PORT}/api/health" >/dev/null 2>&1; then
                healthy="true"
                break
            fi
            sleep 1
        done

        if [[ "$healthy" != "true" ]]; then
            err "Application failed health check after update! Recent logs:"
            journalctl -u "$SERVICE_NAME" -n 40 --no-pager >&2 || true
            rollback
            exit 1
        fi
        ok "Service is healthy."
    fi

    # --- 9. Prune old backups ---
    if [[ "$KEEP_BACKUPS" =~ ^[0-9]+$ ]] && [[ "$KEEP_BACKUPS" -gt 0 ]]; then
        mapfile -t all_backups < <(find "$BACKUP_DIR" -maxdepth 1 -mindepth 1 -type d -name "pre-update-*" | sort -r)
        if [[ "${#all_backups[@]}" -gt "$KEEP_BACKUPS" ]]; then
            for old_bkp in "${all_backups[@]:$KEEP_BACKUPS}"; do
                rm -rf "$old_bkp"
            done
        fi
    fi

    local NEW_COMMIT
    NEW_COMMIT="$(git rev-parse HEAD)"
    echo ""
    echo "=================================================================="
    echo " CampusArena Update Complete!"
    echo "=================================================================="
    echo " Previous commit : ${OLD_COMMIT:0:7}"
    echo " Current commit  : ${NEW_COMMIT:0:7}"
    if [[ "$OLD_COMMIT" != "$NEW_COMMIT" ]]; then
        echo " Changes pulled  :"
        git log --oneline "${OLD_COMMIT}..${NEW_COMMIT}" | sed 's/^/   - /'
    fi
    echo " Safety backup   : ${SNAPSHOT_DIR}"
    echo " Live DB path    : ${DB_PATH}"
    echo "=================================================================="
}

main "$@"
exit 0
