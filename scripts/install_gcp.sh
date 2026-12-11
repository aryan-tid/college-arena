#!/usr/bin/env bash
# =============================================================================
# CampusArena - GCP VM (Ubuntu/Debian) Installation Script
# Repo: https://github.com/aryan-tid/college-arena
#
# Usage:
#   sudo bash scripts/install_gcp.sh
#   sudo bash scripts/install_gcp.sh --domain adityalabs.online --ssl --ssl-email you@example.com
#   curl -fsSL https://raw.githubusercontent.com/aryan-tid/college-arena/master/scripts/install_gcp.sh | sudo bash
# =============================================================================

set -Eeuo pipefail

main() {
    local REPO_URL="${REPO_URL:-https://github.com/aryan-tid/college-arena.git}"
    local BRANCH="${BRANCH:-master}"
    local APP_NAME="${APP_NAME:-campusarena}"
    local APP_USER="${APP_USER:-campusarena}"
    local APP_DIR="${APP_DIR:-/opt/campusarena}"
    local DATA_DIR="${DATA_DIR:-/var/lib/campusarena}"
    local BACKUP_DIR="${BACKUP_DIR:-/var/backups/campusarena}"
    local APP_PORT="${APP_PORT:-8000}"
    local DOMAIN="${DOMAIN:-}"
    local ENABLE_NGINX="${ENABLE_NGINX:-true}"
    local ENABLE_SSL="${ENABLE_SSL:-false}"
    local SSL_EMAIL="${SSL_EMAIL:-}"
    local NON_INTERACTIVE="${NON_INTERACTIVE:-false}"
    local OPERATOR_HANDLE="${OPERATOR_HANDLE:-operator}"
    local OPERATOR_PASSWORD="${OPERATOR_PASSWORD:-}"
    local ALLOW_LOCAL_AUTH="${ALLOW_LOCAL_AUTH:-true}"

    while [[ $# -gt 0 ]]; do
        case "$1" in
            --repo)
                REPO_URL="$2"; shift 2 ;;
            --branch)
                BRANCH="$2"; shift 2 ;;
            --app-dir)
                APP_DIR="$2"; shift 2 ;;
            --data-dir)
                DATA_DIR="$2"; shift 2 ;;
            --backup-dir)
                BACKUP_DIR="$2"; shift 2 ;;
            --port)
                APP_PORT="$2"; shift 2 ;;
            --domain)
                DOMAIN="$2"; shift 2 ;;
            --no-nginx)
                ENABLE_NGINX="false"; shift ;;
            --ssl)
                ENABLE_SSL="true"; shift ;;
            --ssl-email)
                SSL_EMAIL="$2"; ENABLE_SSL="true"; shift 2 ;;
            --operator-handle)
                OPERATOR_HANDLE="$2"; shift 2 ;;
            --operator-password)
                OPERATOR_PASSWORD="$2"; shift 2 ;;
            --non-interactive)
                NON_INTERACTIVE="true"; shift ;;
            -h|--help)
                cat <<EOF
CampusArena GCP VM Installer

Options:
  --repo URL                Git repository URL (default: $REPO_URL)
  --branch NAME             Git branch to deploy (default: $BRANCH)
  --app-dir PATH            Application directory (default: $APP_DIR)
  --data-dir PATH           Persistent SQLite data directory (default: $DATA_DIR)
  --backup-dir PATH         Backup directory (default: $BACKUP_DIR)
  --port PORT               Internal uvicorn port (default: $APP_PORT)
  --domain DOMAIN           Public domain name for Nginx (e.g. adityalabs.online)
  --no-nginx                Skip Nginx setup and expose uvicorn directly on --port
  --ssl                     Enable HTTPS via Let's Encrypt Certbot (requires --domain)
  --ssl-email EMAIL         Email for Certbot registration (implies --ssl)
  --operator-handle NAME    Admin operator username (default: operator)
  --operator-password PASS  Admin operator password (auto-generated if omitted)
  --non-interactive         Do not prompt for input; use flags/defaults
  -h, --help                Show this help message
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

    prompt_if_tty() {
        local var_name="$1"
        local prompt_msg="$2"
        local default_val="$3"
        local is_secret="${4:-false}"
        local reply=""

        if [[ "$NON_INTERACTIVE" == "true" ]] || [[ ! -e /dev/tty ]]; then
            printf -v "$var_name" "%s" "$default_val"
            return
        fi

        if [[ "$is_secret" == "true" ]]; then
            read -r -s -p "$prompt_msg" reply </dev/tty || true
            echo "" >/dev/tty
        else
            read -r -p "$prompt_msg" reply </dev/tty || true
        fi
        if [[ -z "$reply" ]]; then
            reply="$default_val"
        fi
        printf -v "$var_name" "%s" "$reply"
    }

    # --- Pre-flight checks ---
    if [[ "$EUID" -ne 0 ]]; then
        err "Please run this script as root or with sudo: sudo bash $0"
        exit 1
    fi

    if ! command -v apt-get >/dev/null 2>&1 || ! command -v systemctl >/dev/null 2>&1; then
        err "This installer requires a Debian/Ubuntu system with apt-get and systemd."
        exit 1
    fi

    # Optional interactive configuration if flags weren't provided
    if [[ "$NON_INTERACTIVE" != "true" ]] && [[ -e /dev/tty ]]; then
        if [[ -z "$DOMAIN" ]]; then
            prompt_if_tty DOMAIN "Public domain name (leave blank to use VM IP over HTTP): " ""
        fi
        if [[ -n "$DOMAIN" ]] && [[ "$ENABLE_NGINX" == "true" ]] && [[ "$ENABLE_SSL" != "true" ]]; then
            local ssl_choice=""
            prompt_if_tty ssl_choice "Set up free HTTPS SSL with Let's Encrypt for $DOMAIN now? [y/N]: " "n"
            if [[ "$ssl_choice" =~ ^[Yy]$ ]]; then
                ENABLE_SSL="true"
                if [[ -z "$SSL_EMAIL" ]]; then
                    prompt_if_tty SSL_EMAIL "Email address for Let's Encrypt notifications: " ""
                fi
            fi
        fi
        if [[ -z "$OPERATOR_PASSWORD" ]] && [[ ! -f "$APP_DIR/.env" ]]; then
            prompt_if_tty OPERATOR_PASSWORD "Operator (/admin) password (leave blank to auto-generate a strong password): " "" true
        fi
    fi

    # --- 1. Install OS packages ---
    log "Installing system packages..."
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    local pkgs=(git python3 python3-venv python3-pip sqlite3 openssl curl ca-certificates)
    if [[ "$ENABLE_NGINX" == "true" ]]; then
        pkgs+=(nginx)
        if [[ "$ENABLE_SSL" == "true" ]] && [[ -n "$DOMAIN" ]]; then
            pkgs+=(certbot python3-certbot-nginx)
        fi
    fi
    apt-get install -y -qq "${pkgs[@]}"
    ok "System packages installed."

    # --- 2. Create dedicated system user & persistent directories ---
    if ! id -u "$APP_USER" >/dev/null 2>&1; then
        log "Creating system user '$APP_USER'..."
        useradd --system --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$APP_USER"
    else
        log "System user '$APP_USER' already exists."
    fi

    mkdir -p "$APP_DIR" "$DATA_DIR" "$BACKUP_DIR"
    chown -R "$APP_USER:$APP_USER" "$DATA_DIR" "$BACKUP_DIR"
    chmod 750 "$DATA_DIR" "$BACKUP_DIR"

    # --- 3. Clone or verify repository ---
    git config --system --add safe.directory "$APP_DIR" >/dev/null 2>&1 || true

    if [[ -d "$APP_DIR/.git" ]]; then
        warn "Git repository already exists in $APP_DIR; keeping existing checkout."
        warn "Run update_gcp.sh if you want to pull the latest changes."
    else
        log "Cloning $REPO_URL (branch: $BRANCH) into $APP_DIR..."
        rm -rf "${APP_DIR:?}"/* "${APP_DIR:?}"/.[!.]* 2>/dev/null || true
        git clone --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
    fi
    chown -R "$APP_USER:$APP_USER" "$APP_DIR"
    ok "Repository ready at $APP_DIR."

    # --- 4. Set up Python virtualenv & dependencies ---
    log "Setting up Python virtual environment..."
    if [[ ! -d "$APP_DIR/.venv" ]]; then
        python3 -m venv "$APP_DIR/.venv"
    fi
    "$APP_DIR/.venv/bin/pip" install --quiet --upgrade pip
    "$APP_DIR/.venv/bin/pip" install --quiet -r "$APP_DIR/requirements.txt"
    chown -R "$APP_USER:$APP_USER" "$APP_DIR/.venv"
    ok "Python dependencies installed."

    # --- 5. Detect GCP External IP for CORS & instructions ---
    local EXTERNAL_IP=""
    EXTERNAL_IP="$(curl -fsS --max-time 2 -H "Metadata-Flavor: Google" \
        "http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip" 2>/dev/null || true)"
    if [[ -z "$EXTERNAL_IP" ]]; then
        EXTERNAL_IP="$(curl -fsS --max-time 3 https://ifconfig.me 2>/dev/null || true)"
    fi

    # --- 6. Generate .env (never overwrite existing .env) ---
    local ENV_FILE="$APP_DIR/.env"
    local GENERATED_OP_PASS="false"
    if [[ -f "$ENV_FILE" ]]; then
        warn "Existing $ENV_FILE found; preserving it untouched."
    else
        log "Creating production $ENV_FILE..."
        local SECRET_HEX
        SECRET_HEX="$(openssl rand -hex 32)"

        if [[ -z "$OPERATOR_PASSWORD" ]]; then
            OPERATOR_PASSWORD="$(openssl rand -hex 12)"
            GENERATED_OP_PASS="true"
        fi

        local BIND_HOST="127.0.0.1"
        if [[ "$ENABLE_NGINX" != "true" ]]; then
            BIND_HOST="0.0.0.0"
        fi

        local ORIGINS="http://localhost:${APP_PORT},http://127.0.0.1:${APP_PORT}"
        if [[ -n "$DOMAIN" ]]; then
            ORIGINS="https://${DOMAIN},http://${DOMAIN},${ORIGINS}"
        fi
        if [[ -n "$EXTERNAL_IP" ]]; then
            if [[ "$ENABLE_NGINX" == "true" ]]; then
                ORIGINS="http://${EXTERNAL_IP},${ORIGINS}"
            else
                ORIGINS="http://${EXTERNAL_IP}:${APP_PORT},${ORIGINS}"
            fi
        fi

        cat >"$ENV_FILE" <<EOF
# CampusArena Production Environment
CAMPUS_ARENA_ENV=production
CAMPUS_ARENA_HOST=${BIND_HOST}
CAMPUS_ARENA_PORT=${APP_PORT}
CAMPUS_ARENA_DB_PATH=${DATA_DIR}/campusarena.db
CAMPUS_ARENA_SECRET=${SECRET_HEX}
CAMPUS_ARENA_ALLOWED_ORIGINS=${ORIGINS}
CAMPUS_ARENA_SEED_DEMO=false
CAMPUS_ARENA_EXPOSE_DOCS=false

# Operator (/admin) credentials
CAMPUS_ARENA_OPERATOR_HANDLE=${OPERATOR_HANDLE}
CAMPUS_ARENA_OPERATOR_PASSWORD=${OPERATOR_PASSWORD}

# Firebase Google Sign-In (optional; fill from Firebase Console -> Project Settings)
FIREBASE_API_KEY=
FIREBASE_AUTH_DOMAIN=
FIREBASE_PROJECT_ID=
FIREBASE_STORAGE_BUCKET=
FIREBASE_MESSAGING_SENDER_ID=
FIREBASE_APP_ID=
FIREBASE_MEASUREMENT_ID=
FIREBASE_SERVICE_ACCOUNT_PATH=

# Set to false once Firebase Google Sign-In is configured for production
ALLOW_LOCAL_AUTH=${ALLOW_LOCAL_AUTH}
EOF
        chown "$APP_USER:$APP_USER" "$ENV_FILE"
        chmod 600 "$ENV_FILE"
        ok "Created $ENV_FILE (chmod 600)."
    fi

    # --- 7. Configure systemd service ---
    log "Configuring systemd service '${APP_NAME}.service'..."
    local UVICORN_HOST="127.0.0.1"
    local PROXY_FLAGS="--proxy-headers --forwarded-allow-ips=127.0.0.1"
    if [[ "$ENABLE_NGINX" != "true" ]]; then
        UVICORN_HOST="0.0.0.0"
        PROXY_FLAGS=""
    fi

    # Single worker (--workers 1) is required because SSE EventBroadcaster and
    # SlidingWindowRateLimiter are in-memory within the FastAPI process.
    cat >"/etc/systemd/system/${APP_NAME}.service" <<EOF
[Unit]
Description=CampusArena Sports Prediction Platform (FastAPI)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${APP_USER}
Group=${APP_USER}
WorkingDirectory=${APP_DIR}
EnvironmentFile=${ENV_FILE}
ExecStart=${APP_DIR}/.venv/bin/uvicorn backend.main:app --host ${UVICORN_HOST} --port ${APP_PORT} --workers 1 ${PROXY_FLAGS}
Restart=always
RestartSec=3
TimeoutStopSec=20
StandardOutput=journal
StandardError=journal
SyslogIdentifier=${APP_NAME}

# Hardening
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ReadWritePaths=${DATA_DIR} ${APP_DIR}

[Install]
WantedBy=multi-user.target
EOF

    systemctl daemon-reload
    systemctl enable "$APP_NAME"
    systemctl restart "$APP_NAME"
    ok "systemd service started."

    # --- 8. Configure Nginx reverse proxy ---
    if [[ "$ENABLE_NGINX" == "true" ]]; then
        log "Configuring Nginx reverse proxy..."
        local SERVER_NAME="${DOMAIN:-_}"
        local NGINX_CONF="/etc/nginx/sites-available/${APP_NAME}"

        cat >"$NGINX_CONF" <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name ${SERVER_NAME};

    client_max_body_size 5m;

    # Server-Sent Events (SSE) live stream endpoint
    location /api/events {
        proxy_pass http://127.0.0.1:${APP_PORT};
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_buffering off;
        proxy_cache off;
        chunked_transfer_encoding on;
        proxy_read_timeout 86400s;
    }

    location / {
        proxy_pass http://127.0.0.1:${APP_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 60s;
    }
}
EOF

        rm -f /etc/nginx/sites-enabled/default
        ln -sf "$NGINX_CONF" "/etc/nginx/sites-enabled/${APP_NAME}"
        nginx -t
        systemctl enable nginx
        systemctl restart nginx
        ok "Nginx configured and running."

        if [[ "$ENABLE_SSL" == "true" ]] && [[ -n "$DOMAIN" ]]; then
            log "Requesting Let's Encrypt SSL certificate for ${DOMAIN}..."
            local certbot_args=(--nginx -d "$DOMAIN" --redirect --non-interactive --agree-tos)
            if [[ -n "$SSL_EMAIL" ]]; then
                certbot_args+=(--email "$SSL_EMAIL")
            else
                certbot_args+=(--register-unsafely-without-email)
            fi
            if certbot "${certbot_args[@]}"; then
                ok "HTTPS enabled for ${DOMAIN}."
            else
                warn "Certbot failed (ensure DNS A-record for ${DOMAIN} points to ${EXTERNAL_IP:-this VM} and port 80/443 are open in GCP firewall)."
                warn "You can retry later with: sudo certbot --nginx -d ${DOMAIN}"
            fi
        fi
    fi

    # --- 9. Update UFW only if already active ---
    if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
        log "Active UFW firewall detected; opening required ports..."
        if [[ "$ENABLE_NGINX" == "true" ]]; then
            ufw allow 'Nginx Full' >/dev/null
        else
            ufw allow "${APP_PORT}/tcp" >/dev/null
        fi
    fi

    # --- 10. Health check ---
    log "Verifying application health..."
    local healthy="false"
    for _ in $(seq 1 15); do
        if curl -fsS "http://127.0.0.1:${APP_PORT}/api/health" >/dev/null 2>&1; then
            healthy="true"
            break
        fi
        sleep 1
    done

    if [[ "$healthy" != "true" ]]; then
        err "Health check failed! Recent logs:"
        journalctl -u "$APP_NAME" -n 40 --no-pager >&2 || true
        exit 1
    fi

    # Make scripts executable
    chmod +x "$APP_DIR/scripts/"*.sh 2>/dev/null || true

    # --- 11. Summary ---
    local PUBLIC_URL
    if [[ -n "$DOMAIN" ]]; then
        if [[ "$ENABLE_SSL" == "true" ]]; then
            PUBLIC_URL="https://${DOMAIN}"
        else
            PUBLIC_URL="http://${DOMAIN}"
        fi
    elif [[ -n "$EXTERNAL_IP" ]]; then
        if [[ "$ENABLE_NGINX" == "true" ]]; then
            PUBLIC_URL="http://${EXTERNAL_IP}"
        else
            PUBLIC_URL="http://${EXTERNAL_IP}:${APP_PORT}"
        fi
    else
        PUBLIC_URL="http://<VM_EXTERNAL_IP>"
    fi

    echo ""
    echo "=================================================================="
    echo " CampusArena Installation Complete!"
    echo "=================================================================="
    echo " Public URL     : ${PUBLIC_URL}/"
    echo " Admin Console  : ${PUBLIC_URL}/admin"
    echo " App Directory  : ${APP_DIR}"
    echo " SQLite DB      : ${DATA_DIR}/campusarena.db"
    echo " Backups Dir    : ${BACKUP_DIR}"
    echo " Config File    : ${ENV_FILE}"
    echo " Service        : systemctl status ${APP_NAME}"
    echo " Logs           : journalctl -u ${APP_NAME} -f"
    echo " Update Command : sudo bash ${APP_DIR}/scripts/update_gcp.sh"
    if [[ "$GENERATED_OP_PASS" == "true" ]]; then
        echo "------------------------------------------------------------------"
        echo " Operator Handle   : ${OPERATOR_HANDLE}"
        echo " Operator Password : ${OPERATOR_PASSWORD}"
        echo " (Saved in ${ENV_FILE} — store this password safely!)"
    fi
    echo "------------------------------------------------------------------"
    echo " GCP Reminder: Ensure your VM allows HTTP (80) / HTTPS (443) traffic"
    echo " in Google Cloud Console -> Compute Engine -> VM -> Edit -> Firewalls."
    echo "=================================================================="
}

main "$@"
exit 0
