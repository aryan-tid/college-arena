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
    local INCLUDE_WWW="${INCLUDE_WWW:-false}"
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
            --www)
                INCLUDE_WWW="true"; shift ;;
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
  --www                     Also configure and issue SSL for www.<domain>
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

    normalize_domain() {
        local d="$1"
        d="$(printf "%s" "$d" | tr '[:upper:]' '[:lower:]' | xargs)"
        d="${d#https://}"
        d="${d#http://}"
        d="${d%%/*}"
        d="${d%%:*}"
        printf "%s" "$d"
    }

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

    append_allowed_origins() {
        local env_file="$1"
        shift
        local new_origins=("$@")
        [[ -f "$env_file" ]] || return 0

        local current_line current_val
        current_line="$(grep -E "^CAMPUS_ARENA_ALLOWED_ORIGINS=" "$env_file" | tail -n 1 || true)"
        if [[ -z "$current_line" ]]; then
            local joined
            joined="$(IFS=,; echo "${new_origins[*]}")"
            printf "\nCAMPUS_ARENA_ALLOWED_ORIGINS=%s\n" "$joined" >>"$env_file"
            return 0
        fi

        current_val="${current_line#CAMPUS_ARENA_ALLOWED_ORIGINS=}"
        local updated="$current_val"
        local changed="false"
        for origin in "${new_origins[@]}"; do
            if [[ ",${updated}," != *",${origin},"* ]]; then
                updated="${updated:+${updated},}${origin}"
                changed="true"
            fi
        done

        if [[ "$changed" == "true" ]]; then
            python3 - "$env_file" "$updated" <<'PY'
import sys
path, new_val = sys.argv[1], sys.argv[2]
with open(path, "r", encoding="utf-8") as f:
    lines = f.readlines()
out = []
replaced = False
for line in lines:
    if line.startswith("CAMPUS_ARENA_ALLOWED_ORIGINS=") and not replaced:
        out.append(f"CAMPUS_ARENA_ALLOWED_ORIGINS={new_val}\n")
        replaced = True
    else:
        out.append(line)
with open(path, "w", encoding="utf-8") as f:
    f.writelines(out)
PY
            ok "Updated CAMPUS_ARENA_ALLOWED_ORIGINS in $env_file."
        fi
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

    # Detect GCP External IP early so we can show it in domain/DNS prompts
    local EXTERNAL_IP=""
    EXTERNAL_IP="$(curl -fsS --max-time 2 -H "Metadata-Flavor: Google" \
        "http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip" 2>/dev/null || true)"
    if [[ -z "$EXTERNAL_IP" ]]; then
        EXTERNAL_IP="$(curl -fsS --max-time 3 https://ifconfig.me 2>/dev/null || true)"
    fi

    # --- Interactive Domain, HTTPS SSL & Operator Setup ---
    if [[ -n "$DOMAIN" ]]; then
        DOMAIN="$(normalize_domain "$DOMAIN")"
    fi

    if [[ "$NON_INTERACTIVE" != "true" ]] && [[ -e /dev/tty ]]; then
        if [[ -z "$DOMAIN" ]] && [[ "$ENABLE_NGINX" == "true" ]]; then
            echo "" >/dev/tty
            echo "------------------------------------------------------------------" >/dev/tty
            echo " Domain & HTTPS Setup" >/dev/tty
            if [[ -n "$EXTERNAL_IP" ]]; then
                echo " This VM's external IP is: ${EXTERNAL_IP}" >/dev/tty
                echo " Point your domain's DNS A record to ${EXTERNAL_IP} for HTTPS." >/dev/tty
            fi
            echo "------------------------------------------------------------------" >/dev/tty
            prompt_if_tty DOMAIN "Enter your domain name (e.g. adityalabs.online, or Enter for IP-only): " ""
            DOMAIN="$(normalize_domain "$DOMAIN")"
        fi

        if [[ -n "$DOMAIN" ]] && [[ "$ENABLE_NGINX" == "true" ]]; then
            if [[ "$INCLUDE_WWW" != "true" ]] && [[ "$DOMAIN" != www.* ]]; then
                local www_choice=""
                prompt_if_tty www_choice "Also include www.${DOMAIN} (must have DNS A record)? [y/N]: " "n"
                if [[ "$www_choice" =~ ^[Yy]$ ]]; then
                    INCLUDE_WWW="true"
                fi
            fi

            if [[ "$ENABLE_SSL" != "true" ]]; then
                local ssl_choice=""
                prompt_if_tty ssl_choice "Issue a free Let's Encrypt SSL certificate for ${DOMAIN} (HTTPS)? [Y/n]: " "y"
                if [[ "$ssl_choice" =~ ^[Yy]$ ]]; then
                    ENABLE_SSL="true"
                fi
            fi

            if [[ "$ENABLE_SSL" == "true" ]] && [[ -z "$SSL_EMAIL" ]]; then
                prompt_if_tty SSL_EMAIL "Email for Let's Encrypt expiry notices (optional, Enter to skip): " ""
            fi
        fi

        if [[ -z "$OPERATOR_PASSWORD" ]] && [[ ! -f "$APP_DIR/.env" ]]; then
            prompt_if_tty OPERATOR_PASSWORD "Operator (/admin) password (leave blank to auto-generate a strong password): " "" true
        fi
    fi

    if [[ "$ENABLE_SSL" == "true" ]] && [[ -z "$DOMAIN" ]]; then
        err "--ssl requires a domain name (--domain yourdomain.com)."
        exit 1
    fi

    local DOMAINS=()
    if [[ -n "$DOMAIN" ]]; then
        DOMAINS+=("$DOMAIN")
        if [[ "$INCLUDE_WWW" == "true" ]] && [[ "$DOMAIN" != www.* ]]; then
            DOMAINS+=("www.${DOMAIN}")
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

    # --- 5. Generate or update .env (preserving existing secrets & DB) ---
    local ENV_FILE="$APP_DIR/.env"
    local GENERATED_OP_PASS="false"
    if [[ -f "$ENV_FILE" ]]; then
        warn "Existing $ENV_FILE found; preserving secrets and configuration."
        if [[ "${#DOMAINS[@]}" -gt 0 ]]; then
            local domain_origins=()
            for d in "${DOMAINS[@]}"; do
                domain_origins+=("https://${d}" "http://${d}")
            done
            append_allowed_origins "$ENV_FILE" "${domain_origins[@]}"
        fi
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
        for d in "${DOMAINS[@]}"; do
            ORIGINS="https://${d},http://${d},${ORIGINS}"
        done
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

    # --- 6. Configure systemd service ---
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

    # --- 7. Update UFW before Nginx/Certbot if already active ---
    if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
        log "Active UFW firewall detected; opening required ports..."
        if [[ "$ENABLE_NGINX" == "true" ]]; then
            ufw allow 'Nginx Full' >/dev/null
        else
            ufw allow "${APP_PORT}/tcp" >/dev/null
        fi
    fi

    # --- 8. Configure Nginx reverse proxy & Let's Encrypt SSL ---
    local SSL_ISSUED="false"
    if [[ "$ENABLE_NGINX" == "true" ]]; then
        log "Configuring Nginx reverse proxy..."
        local SERVER_NAME="_"
        if [[ "${#DOMAINS[@]}" -gt 0 ]]; then
            SERVER_NAME="${DOMAINS[*]}"
        fi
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

        if [[ "$ENABLE_SSL" == "true" ]] && [[ "${#DOMAINS[@]}" -gt 0 ]]; then
            # Check DNS resolution before calling Certbot
            local dns_ok="true"
            if [[ -n "$EXTERNAL_IP" ]]; then
                for d in "${DOMAINS[@]}"; do
                    local resolved_ips
                    resolved_ips="$(getent ahostsv4 "$d" 2>/dev/null | awk '{print $1}' | sort -u || true)"
                    if [[ -z "$resolved_ips" ]] || ! grep -qx "$EXTERNAL_IP" <<<"$resolved_ips"; then
                        warn "DNS for ${d} resolves to [${resolved_ips:-nothing}], expected VM IP ${EXTERNAL_IP}."
                        dns_ok="false"
                    fi
                done
            fi

            local run_certbot="true"
            if [[ "$dns_ok" != "true" ]] && [[ "$NON_INTERACTIVE" != "true" ]] && [[ -e /dev/tty ]]; then
                local proceed_ssl=""
                prompt_if_tty proceed_ssl "DNS may not point to this VM yet. Attempt Certbot SSL issuance anyway? [y/N]: " "n"
                if [[ ! "$proceed_ssl" =~ ^[Yy]$ ]]; then
                    run_certbot="false"
                    local retry_domains=""
                    for d in "${DOMAINS[@]}"; do
                        retry_domains+=" -d ${d}"
                    done
                    warn "Skipped Certbot. Once DNS propagates, issue the SSL cert with:"
                    warn "  sudo certbot --nginx${retry_domains} --redirect"
                fi
            fi

            if [[ "$run_certbot" == "true" ]]; then
                log "Requesting Let's Encrypt SSL certificate for: ${DOMAINS[*]}..."
                local certbot_args=(--nginx --redirect --non-interactive --agree-tos --keep-until-expiring)
                for d in "${DOMAINS[@]}"; do
                    certbot_args+=(-d "$d")
                done
                if [[ -n "$SSL_EMAIL" ]]; then
                    certbot_args+=(--email "$SSL_EMAIL")
                else
                    certbot_args+=(--register-unsafely-without-email)
                fi
                if certbot "${certbot_args[@]}"; then
                    SSL_ISSUED="true"
                    systemctl enable certbot.timer >/dev/null 2>&1 || true
                    systemctl start certbot.timer >/dev/null 2>&1 || true
                    ok "HTTPS SSL certificate issued and auto-renewal enabled for ${DOMAINS[*]}."
                else
                    local retry_domains=""
                    for d in "${DOMAINS[@]}"; do
                        retry_domains+=" -d ${d}"
                    done
                    warn "Certbot failed. Ensure DNS A-record(s) point to ${EXTERNAL_IP:-this VM} and ports 80 & 443 are open in GCP firewall."
                    warn "Retry anytime with: sudo certbot --nginx${retry_domains} --redirect"
                fi
            fi
        fi
    fi

    # --- 9. Health check ---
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

    # --- 10. Summary ---
    local PUBLIC_URL
    if [[ -n "$DOMAIN" ]]; then
        if [[ "$SSL_ISSUED" == "true" ]]; then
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
    if [[ "${#DOMAINS[@]}" -gt 0 ]]; then
        echo " Domain(s)      : ${DOMAINS[*]}"
        echo " HTTPS / SSL    : $([[ "$SSL_ISSUED" == "true" ]] && echo "Enabled (Let's Encrypt auto-renew)" || echo "Pending")"
    fi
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
    echo " GCP & Firebase Reminders:"
    echo "  1. In GCP Console -> VM -> Firewalls, enable Allow HTTP & HTTPS."
    if [[ -n "$DOMAIN" ]]; then
        echo "  2. In Firebase Console -> Auth -> Authorized domains, add: ${DOMAIN}"
    fi
    echo "=================================================================="
}

main "$@"
exit 0
