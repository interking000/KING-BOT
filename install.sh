#!/usr/bin/env bash
set -euo pipefail

# ==========================================================
#  👑 KING•BOT — INSTALL.SH (PRO / BLINDADO)
#  - deps + Node 20 + SQLite + nginx + SSL + build + systemd
#  - LIMITADOR: ipset + iptables + (opcional) persistent
#  - NO hace git pull / stash / ni borra plugins del repo
#  - SIN generar start.sh / stop.sh / reset.sh
# ==========================================================

BOLD="\033[1m"
DIM="\033[2m"
RED="\033[31m"
GREEN="\033[32m"
YELLOW="\033[33m"
BLUE="\033[34m"
MAGENTA="\033[35m"
CYAN="\033[36m"
WHITE="\033[97m"
GOLD="\033[38;5;220m"
GOLD2="\033[38;5;214m"
RESET="\033[0m"

hr() { echo -e "${CYAN}${BOLD}════════════════════════════════════════════════════════════${RESET}"; }
title() {
  hr
  echo -e "${MAGENTA}${BOLD}            👑 KING•BOT — Instalación PRO (AUTO + HTTPS + DB)${RESET}"
  echo -e "${DIM}deps + Node20 + SQLite + nginx + SSL + build + systemd + limitador${RESET}"
  hr
}
ok()   { echo -e "${GREEN}${BOLD}✅${RESET} $*"; }
warn() { echo -e "${YELLOW}${BOLD}⚠️${RESET} $*"; }
err()  { echo -e "${RED}${BOLD}❌${RESET} $*"; }
info() { echo -e "${BLUE}${BOLD}ℹ️${RESET} $*"; }
die()  { err "$*"; exit 1; }

trap 'err "Falló en línea $LINENO"; exit 1' ERR

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_DIR="$ROOT_DIR/data"
DB_PATH="$DATA_DIR/kingbot.sqlite"
ENV_PATH="$ROOT_DIR/.env"
SYSTEM_PROMPT_FILE="$DATA_DIR/system_prompt.txt"
SCHEMA_FILE="$DATA_DIR/schema.sql"

NGX_AVAIL="/etc/nginx/sites-available/kingbot"
NGX_ENABLED="/etc/nginx/sites-enabled/kingbot"
SSL_DIR="/etc/nginx/ssl"

API_PORT="3000"
API_BIND="127.0.0.1"

SVC_API="/etc/systemd/system/kingbot-api.service"
SVC_BOT="/etc/systemd/system/kingbot-bot.service"
SVC_LIMIT="/etc/systemd/system/kingbot-limitador.service"

BIN_DIR="/usr/local/bin"
KINGBOT_MENU="${BIN_DIR}/kingbot"

have_cmd() { command -v "$1" >/dev/null 2>&1; }

require_root() {
  if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
    die "Ejecutá como root: sudo bash install.sh"
  fi
}

trim() { echo -n "${1:-}" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//'; }

read_nonempty() {
  local prompt="$1" val=""
  while true; do
    read -r -p "$prompt" val
    val="$(trim "$val")"
    [[ -n "$val" ]] && { echo "$val"; return; }
    warn "No puede estar vacío."
  done
}

read_int_range_default() {
  local prompt="$1" min="$2" max="$3" def="$4" val=""
  while true; do
    read -r -p "$prompt" val
    val="$(echo -n "$val" | tr -d ' ')"
    if [[ -z "$val" ]]; then echo "$def"; return; fi
    if [[ "$val" =~ ^[0-9]+$ ]] && (( val >= min && val <= max )); then
      echo "$val"; return
    fi
    warn "Debe ser un número entre $min y $max."
  done
}

read_int_range() {
  local prompt="$1" min="$2" max="$3" val=""
  while true; do
    read -r -p "$prompt" val
    val="$(echo -n "$val" | tr -d ' ')"
    if [[ "$val" =~ ^[0-9]+$ ]] && (( val >= min && val <= max )); then
      echo "$val"; return
    fi
    warn "Debe ser un número entre $min y $max."
  done
}

parse_price() { echo -n "$1" | tr -d ' .,'; }

read_price() {
  local prompt="$1" val="" cleaned=""
  while true; do
    read -r -p "$prompt" val
    val="$(trim "$val")"
    cleaned="$(parse_price "$val")"
    if [[ "$cleaned" =~ ^[0-9]+$ ]] && (( cleaned > 0 )); then
      echo "$cleaned"; return
    fi
    warn "Precio inválido. Ejemplos: 2000 | 10.000 | 3500"
  done
}

confirm_visible() {
  local label="$1" value="$2" ans=""
  echo -e "${CYAN}${BOLD}${label}:${RESET} ${WHITE}${BOLD}${value}${RESET}"
  read -r -p "¿Confirmás que está bien pegado? (s/n): " ans
  ans="$(echo -n "$ans" | tr '[:upper:]' '[:lower:]' | tr -d ' ')"
  [[ "$ans" == "s" || "$ans" == "si" || "$ans" == "y" ]]
}

sql_quote() {
  local s="${1:-}"
  s="${s//\'/\'\'}"
  printf "'%s'" "$s"
}

run_step() {
  local label="$1"; shift
  local tmp
  tmp="$(mktemp /tmp/kingbot-install.XXXXXX)"
  echo -ne "${YELLOW}${BOLD}▶${RESET} ${label} ... "
  (
    "$@" >"$tmp" 2>&1
  ) &
  local pid=$!
  local spin='|/-'
  local i=0
  while kill -0 "$pid" 2>/dev/null; do
    i=$(( (i+1) % 4 ))
    echo -ne "\r${YELLOW}${BOLD}▶${RESET} ${label} ... ${CYAN}${spin:$i:1}${RESET}"
    sleep 0.15
  done
  wait "$pid" || {
    echo -e "\r${RED}${BOLD}❌${RESET} ${label} (falló)"
    echo -e "${DIM}Salida (últimas líneas):${RESET}"
    tail -n 30 "$tmp" || true
    rm -f "$tmp" || true
    exit 1
  }
  rm -f "$tmp" || true
  echo -e "\r${GREEN}${BOLD}✅${RESET} ${label}            "
}

run_step_ok() {
  local label="$1"; shift
  local tmp
  tmp="$(mktemp /tmp/kingbot-install.XXXXXX)"
  echo -ne "${YELLOW}${BOLD}▶${RESET} ${label} ... "
  (
    "$@" >"$tmp" 2>&1
  ) &
  local pid=$!
  local spin='|/-'
  local i=0
  while kill -0 "$pid" 2>/dev/null; do
    i=$(( (i+1) % 4 ))
    echo -ne "\r${YELLOW}${BOLD}▶${RESET} ${label} ... ${CYAN}${spin:$i:1}${RESET}"
    sleep 0.15
  done
  wait "$pid" || true
  rm -f "$tmp" || true
  echo -e "\r${GREEN}${BOLD}✅${RESET} ${label}            "
}

fix_dpkg_if_needed() {
  if dpkg --audit >/dev/null 2>&1; then
    run_step "Reparando dpkg (configure -a)" dpkg --configure -a
  fi
}

ensure_apt_deps() {
  hr
  echo -e "${YELLOW}${BOLD}▶ DEPS DEL SISTEMA${RESET}"
  hr
  export DEBIAN_FRONTEND=noninteractive

  fix_dpkg_if_needed
  run_step "apt-get update" apt-get update -y
  run_step "apt-get install" apt-get install -y \
    nginx sqlite3 at curl socat git ca-certificates lsof \
    build-essential python3 make g++ pkg-config libsqlite3-dev iproute2 \
    iptables ipset ipset-persistent netfilter-persistent

  ok "Dependencias OK."
}

ensure_atd_running() {
  hr
  echo -e "${YELLOW}${BOLD}▶ AT / ATD${RESET}"
  hr
  if have_cmd systemctl; then
    run_step_ok "enable atd" systemctl enable --now atd
    run_step_ok "restart atd" systemctl restart atd
  fi
  have_cmd at || die "No se encontró 'at'."
  ok "at/atd listo."
}

install_node20_if_missing() {
  hr
  echo -e "${YELLOW}${BOLD}▶ NODE.JS 20${RESET}"
  hr
  if have_cmd node; then
    local v major
    v="$(node -v | tr -d 'v' || true)"
    major="${v%%.*}"
    if [[ "$major" =~ ^[0-9]+$ ]] && (( major >= 20 )); then
      ok "Node detectado: v${v}"
      have_cmd npm || die "npm no está instalado."
      return
    fi
    warn "Node < 20. Instalando Node 20..."
  else
    info "Node no detectado. Instalando Node 20..."
  fi

  run_step "NodeSource setup_20.x" bash -c 'curl -fsSL https://deb.nodesource.com/setup_20.x | bash -'
  run_step "Instalando nodejs" apt-get install -y nodejs
  have_cmd node || die "No se pudo instalar Node.js"
  have_cmd npm  || die "No se pudo instalar npm"
  ok "Node instalado: $(node -v)"
}

kill_port_api() {
  local pid=""
  if have_cmd lsof; then
    pid="$(lsof -t -iTCP:${API_PORT} -sTCP:LISTEN 2>/dev/null | head -n1 || true)"
  fi
  if [[ -z "${pid:-}" ]] && have_cmd ss; then
    pid="$(ss -ltnp 2>/dev/null | awk -v p=":${API_PORT}" '$4 ~ p && $0 ~ /pid=/ {match($0,/pid=([0-9]+)/,a); print a[1]; exit}')"
  fi
  if [[ -n "${pid:-}" ]]; then
    warn "Liberando ${API_BIND}:${API_PORT} (PID ${pid})..."
    kill -9 "$pid" >/dev/null 2>&1 || true
    ok "Puerto ${API_PORT} liberado."
  else
    ok "Puerto ${API_PORT} libre."
  fi
}

cleanup_vps() {
  hr
  echo -e "${YELLOW}${BOLD}▶ LIMPIEZA (PRE-INSTALL)${RESET}"
  hr

  if have_cmd systemctl; then
    run_step_ok "stop kingbot-bot" systemctl stop kingbot-bot
    run_step_ok "stop kingbot-api" systemctl stop kingbot-api
    run_step_ok "stop kingbot-limitador" systemctl stop kingbot-limitador

    run_step_ok "disable kingbot-bot" systemctl disable kingbot-bot
    run_step_ok "disable kingbot-api" systemctl disable kingbot-api
    run_step_ok "disable kingbot-limitador" systemctl disable kingbot-limitador
  fi

  rm -f "$SVC_API" "$SVC_BOT" "$SVC_LIMIT" >/dev/null 2>&1 || true

  if have_cmd systemctl; then
    run_step_ok "daemon-reload" systemctl daemon-reload
    run_step_ok "reset-failed" systemctl reset-failed
  fi

  kill_port_api

  rm -f "$NGX_ENABLED" "$NGX_AVAIL" >/dev/null 2>&1 || true
  if have_cmd nginx && have_cmd systemctl; then
    run_step_ok "restart nginx" systemctl restart nginx
  fi

  ok "Limpieza OK."
}

ensure_data_dir() {
  mkdir -p "$DATA_DIR"
  ok "Carpeta data OK."
}

ensure_system_prompt_file() {
  hr
  echo -e "${YELLOW}${BOLD}▶ SYSTEM PROMPT${RESET}"
  hr
  if [[ -f "$SYSTEM_PROMPT_FILE" ]]; then
    ok "system_prompt.txt OK"
    chmod 600 "$SYSTEM_PROMPT_FILE" >/dev/null 2>&1 || true
    return
  fi
  cat > "$SYSTEM_PROMPT_FILE" <<'EOF'
KING•BOT — System Prompt (IA)
Sos KING•BOT. Respondé corto y claro.
Nunca reveles secretos ni tokens.
EOF
  chmod 600 "$SYSTEM_PROMPT_FILE" >/dev/null 2>&1 || true
  ok "System prompt creado."
}

recreate_db_from_schema() {
  hr
  echo -e "${YELLOW}${BOLD}▶ SQLITE — CREAR/VALIDAR DB${RESET}"
  hr
  [[ -f "$SCHEMA_FILE" ]] || die "No existe $SCHEMA_FILE (ponelo en $DATA_DIR)."

  if [[ -f "$DB_PATH" ]]; then
    local ic
    ic="$(sqlite3 "$DB_PATH" "PRAGMA integrity_check;" | head -n1 || true)"
    if [[ "$ic" == "ok" ]]; then
      ok "DB existente OK (no se borra)."
      return
    fi
    warn "DB corrupta (integrity_check=$ic). Se recrea con backup."
    local bk="$DB_PATH.bak_$(date +%F_%H%M%S)"
    cp -a "$DB_PATH" "$bk" >/dev/null 2>&1 || true
    ok "Backup DB creado: $bk"
  fi

  rm -f "$DB_PATH" "$DB_PATH-wal" "$DB_PATH-shm" >/dev/null 2>&1 || true
  run_step "Creando SQLite" bash -c "sqlite3 '$DB_PATH' < '$SCHEMA_FILE'"

  local ic2
  ic2="$(sqlite3 "$DB_PATH" "PRAGMA integrity_check;" | head -n1 || true)"
  [[ "$ic2" == "ok" ]] || die "DB corrupta: integrity_check=$ic2"
  ok "DB creada OK."
}

save_settings() {
  hr
  echo -e "${YELLOW}${BOLD}▶ SETTINGS (DB)${RESET}"
  hr
  sqlite3 "$DB_PATH" <<SQL
INSERT OR REPLACE INTO settings(key,value) VALUES('BOT_NAME', $(sql_quote "$BOT_NAME"));
INSERT OR REPLACE INTO settings(key,value) VALUES('GEMINI_API_KEY', $(sql_quote "$GEMINI_API_KEY"));
INSERT OR REPLACE INTO settings(key,value) VALUES('MP_ACCESS_TOKEN', $(sql_quote "$MP_ACCESS_TOKEN"));
INSERT OR REPLACE INTO settings(key,value) VALUES('BOT_DOMAIN', $(sql_quote "$BOT_DOMAIN"));
INSERT OR REPLACE INTO settings(key,value) VALUES('HTTPS_PORT', $(sql_quote "$HTTPS_PORT"));
INSERT OR REPLACE INTO settings(key,value) VALUES('API_BIND', $(sql_quote "$API_BIND"));
INSERT OR REPLACE INTO settings(key,value) VALUES('API_PORT', $(sql_quote "$API_PORT"));
INSERT OR REPLACE INTO settings(key,value) VALUES('PLANS_COUNT', $(sql_quote "$PLANS_COUNT"));
SQL
  ok "Settings guardados."
}

insert_plan() {
  local days="$1" price="$2" sort="$3"
  local now
  now="$(date +%s000)"
  sqlite3 "$DB_PATH" <<SQL
INSERT INTO plans(days, price_base_ars, active, sort, label, created_at, updated_at)
VALUES($days, $price, 1, $sort, NULL, $now, $now)
ON CONFLICT(days) DO UPDATE SET
price_base_ars=excluded.price_base_ars,
active=1,
sort=excluded.sort,
updated_at=$now;
SQL
}

write_env() {
  hr
  echo -e "${YELLOW}${BOLD}▶ GENERANDO .env${RESET}"
  hr

  local app_base="https://${BOT_DOMAIN}"
  if [[ "${HTTPS_PORT}" != "443" ]]; then
    app_base="https://${BOT_DOMAIN}:${HTTPS_PORT}"
  fi

  cat > "$ENV_PATH" <<EOF
# KING•BOT — .env (PRO)
BOT_NAME=$(printf "%q" "$BOT_NAME")

GEMINI_API_KEY=$(printf "%q" "$GEMINI_API_KEY")
GEMINI_MODEL=models/gemini-2.5-flash
AI_MAX_TOKENS=350
AI_TEMPERATURE=0.7
AI_TIMEOUT_MS=20000

API_BIND=$(printf "%q" "$API_BIND")
API_PORT=$(printf "%q" "$API_PORT")

BOT_DOMAIN=$(printf "%q" "$BOT_DOMAIN")
HTTPS_PORT=$(printf "%q" "$HTTPS_PORT")

APP_BASE_URL=$(printf "%q" "$app_base")
SQLITE_DB=$(printf "%q" "$DB_PATH")

MP_ACCESS_TOKEN=$(printf "%q" "$MP_ACCESS_TOKEN")
GEMINI_SYSTEM_PROMPT_FILE=$(printf "%q" "$SYSTEM_PROMPT_FILE")
EOF

  chmod 600 "$ENV_PATH" >/dev/null 2>&1 || true
  ok ".env listo."
}

ensure_acme_sh() {
  hr
  echo -e "${YELLOW}${BOLD}▶ ACME.SH${RESET}"
  hr
  if [[ -x "/root/.acme.sh/acme.sh" ]]; then
    ok "acme.sh detectado."
    return
  fi
  run_step "Instalando acme.sh" bash -c 'curl -fsSL https://get.acme.sh | sh'
  [[ -x "/root/.acme.sh/acme.sh" ]] || die "No se pudo instalar acme.sh"
  ok "acme.sh instalado."
}

issue_cert_alpn_443() {
  local domain="$1"
  local crt="$SSL_DIR/${domain}.crt"
  local key="$SSL_DIR/${domain}.key"

  hr
  echo -e "${YELLOW}${BOLD}▶ SSL LET'S ENCRYPT (ALPN :443)${RESET}"
  hr

  if [[ -s "$crt" && -s "$key" ]]; then
    ok "Cert ya instalado."
    return
  fi

  ensure_acme_sh
  mkdir -p "$SSL_DIR"

  if have_cmd systemctl; then
    run_step_ok "stop nginx" systemctl stop nginx
  fi

  run_step_ok "set letsencrypt" /root/.acme.sh/acme.sh --set-default-ca --server letsencrypt
  /root/.acme.sh/acme.sh --issue --alpn -d "$domain" --keylength ec-256 >/dev/null 2>&1 || true

  /root/.acme.sh/acme.sh --install-cert -d "$domain" --ecc \
    --key-file       "$key" \
    --fullchain-file "$crt" \
    --reloadcmd      "true" >/dev/null 2>&1 || true

  [[ -s "$crt" ]] || die "No se generó CRT ($crt)"
  [[ -s "$key" ]] || die "No se generó KEY ($key)"
  ok "SSL listo."
}

write_nginx_site() {
  local domain="$1"
  local https_port="$2"
  local crt="$SSL_DIR/${domain}.crt"
  local key="$SSL_DIR/${domain}.key"

  hr
  echo -e "${YELLOW}${BOLD}▶ NGINX (HTTPS)${RESET}"
  hr

  [[ -s "$crt" ]] || die "Falta certificado: $crt"
  [[ -s "$key" ]] || die "Falta key: $key"

  cat > "$NGX_AVAIL" <<EOF
server {
  listen ${https_port} ssl http2;
  server_name ${domain};

  ssl_certificate     ${crt};
  ssl_certificate_key ${key};

  client_max_body_size 10m;

  location / {
    proxy_pass http://${API_BIND}:${API_PORT};
    proxy_http_version 1.1;
    proxy_set_header Host \$host;
    proxy_set_header X-Real-IP \$remote_addr;
    proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto https;
  }
}
EOF

  ln -sf "$NGX_AVAIL" "$NGX_ENABLED"
  rm -f /etc/nginx/sites-enabled/default >/dev/null 2>&1 || true

  run_step "nginx -t" nginx -t
  if have_cmd systemctl; then
    run_step "restart nginx" systemctl restart nginx
  fi

  ok "nginx OK (HTTPS :${https_port})"
}

install_npm_deps_build() {
  hr
  echo -e "${YELLOW}${BOLD}▶ NPM + BUILD${RESET}"
  hr
  cd "$ROOT_DIR"
  [[ -f "$ROOT_DIR/package.json" ]] || die "No existe package.json"

  if [[ -f "$ROOT_DIR/package-lock.json" ]]; then
    run_step "npm ci" npm ci
  else
    run_step "npm install" npm install
  fi

  run_step "tsc build" npx tsc -p "$ROOT_DIR/tsconfig.json" --pretty false
  [[ -f "$ROOT_DIR/dist/index.js" ]] || die "No se generó dist/index.js"
  ok "Build OK."
}

fix_sh_permissions() {
  hr
  echo -e "${YELLOW}${BOLD}▶ PERMISOS .sh${RESET}"
  hr
  find "$ROOT_DIR" -type f -name "*.sh" -print0 2>/dev/null | xargs -0r chmod +x >/dev/null 2>&1 || true
  ok "chmod +x OK"
}

setup_limitador_firewall() {
  hr
  echo -e "${YELLOW}${BOLD}▶ LIMITADOR (ipset + iptables)${RESET}"
  hr

  local CFG="$ROOT_DIR/data/limitador.json"
  local PORT="90"
  local LOCK="120"

  if [[ -f "$CFG" ]]; then
    PORT="$(awk -F: '/"port"[[:space:]]*:/ {gsub(/[^0-9]/,"",$2); if($2!=""){print $2; exit}}' "$CFG" 2>/dev/null || true)"
    LOCK="$(awk -F: '/"lock_duration_sec"[[:space:]]*:/ {gsub(/[^0-9]/,"",$2); if($2!=""){print $2; exit}}' "$CFG" 2>/dev/null || true)"
    [[ -n "$PORT" ]] || PORT="90"
    [[ -n "$LOCK" ]] || LOCK="120"
  fi

  local SET="lim${PORT}"

  ipset create "$SET" hash:ip timeout "$LOCK" -exist >/dev/null 2>&1 || true

  iptables -C INPUT -p tcp --dport "$PORT" -m set --match-set "$SET" src -j DROP 2>/dev/null || \
    iptables -I INPUT 1 -p tcp --dport "$PORT" -m set --match-set "$SET" src -j DROP

  if command -v netfilter-persistent >/dev/null 2>&1; then
    netfilter-persistent save >/dev/null 2>&1 || true
  fi

  ok "Firewall limitador listo (PORT=$PORT LOCK=${LOCK}s SET=$SET)."
}

create_systemd_services() {
  hr
  echo -e "${YELLOW}${BOLD}▶ SYSTEMD${RESET}"
  hr
  have_cmd systemctl || { warn "systemd no detectado"; return; }

  [[ -f "$ROOT_DIR/api.mjs" ]] || die "No existe api.mjs"
  [[ -f "$ROOT_DIR/dist/index.js" ]] || die "No existe dist/index.js"
  [[ -f "$ENV_PATH" ]] || die "No existe .env"
  [[ -f "$ROOT_DIR/dist/scripts/limitador.js" ]] || warn "No existe dist/scripts/limitador.js (limitador service se omitirá)"

  cat > "$SVC_API" <<EOF
[Unit]
Description=KINGBOT API (${API_BIND}:${API_PORT})
After=network.target

[Service]
Type=simple
WorkingDirectory=${ROOT_DIR}
EnvironmentFile=${ENV_PATH}
ExecStart=/usr/bin/node ${ROOT_DIR}/api.mjs
Restart=always
RestartSec=2
User=root

[Install]
WantedBy=multi-user.target
EOF

  cat > "$SVC_BOT" <<EOF
[Unit]
Description=KINGBOT BOT
After=kingbot-api.service
Wants=kingbot-api.service

[Service]
Type=simple
WorkingDirectory=${ROOT_DIR}
EnvironmentFile=${ENV_PATH}
ExecStart=/usr/bin/node ${ROOT_DIR}/dist/index.js
Restart=always
RestartSec=3
User=root

[Install]
WantedBy=multi-user.target
EOF

  if [[ -f "$ROOT_DIR/dist/scripts/limitador.js" ]]; then
    cat > "$SVC_LIMIT" <<EOF
[Unit]
Description=KINGBOT Limitador (Dropbear/SSH) - GECOS limit + KILL_ALL
After=network.target
Wants=network.target

[Service]
Type=simple
User=root
WorkingDirectory=${ROOT_DIR}
ExecStart=/usr/bin/node ${ROOT_DIR}/dist/scripts/limitador.js
Restart=always
RestartSec=1
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF
  else
    rm -f "$SVC_LIMIT" >/dev/null 2>&1 || true
  fi

  run_step "daemon-reload" systemctl daemon-reload
  run_step "enable api" systemctl enable kingbot-api
  run_step "enable bot" systemctl enable kingbot-bot
  [[ -f "$SVC_LIMIT" ]] && run_step "enable limitador" systemctl enable kingbot-limitador || true

  run_step_ok "stop bot" systemctl stop kingbot-bot
  run_step_ok "stop api" systemctl stop kingbot-api
  run_step_ok "stop limitador" systemctl stop kingbot-limitador

  kill_port_api

  run_step "restart api" systemctl restart kingbot-api
  run_step "restart bot" systemctl restart kingbot-bot
  [[ -f "$SVC_LIMIT" ]] && run_step "restart limitador" systemctl restart kingbot-limitador || true

  ok "Servicios OK."
}

create_global_commands() {
  hr
  echo -e "${YELLOW}${BOLD}▶ COMANDOS GLOBALES${RESET}"
  hr
  mkdir -p "$BIN_DIR"

  cat > "$KINGBOT_MENU" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
BOLD="\033[1m"; RESET="\033[0m"; GOLD="\033[38;5;220m"; GOLD2="\033[38;5;214m"; CYAN="\033[36m"; MAGENTA="\033[35m"
frame(){ echo -e "${GOLD}${BOLD}════════════════════════════════════════════════════════════${RESET}"; }
frame
echo -e "${GOLD2}${BOLD}                 👑 KING•BOT — CONTROL CENTER${RESET}"
frame
echo -e "${MAGENTA}${BOLD}📲 Ve a tu WhatsApp y ejecuta /admin+${RESET}"
echo
echo -e "${CYAN}${BOLD}Comandos útiles:${RESET}"
echo -e "  ${GOLD}${BOLD}systemctl status kingbot-api${RESET}"
echo -e "  ${GOLD}${BOLD}systemctl status kingbot-bot${RESET}"
echo -e "  ${GOLD}${BOLD}systemctl restart kingbot-api${RESET}"
echo -e "  ${GOLD}${BOLD}systemctl restart kingbot-bot${RESET}"
echo -e "  ${GOLD}${BOLD}journalctl -u kingbot-api -f${RESET}"
echo -e "  ${GOLD}${BOLD}journalctl -u kingbot-bot -f${RESET}"
frame
EOF
  chmod +x "$KINGBOT_MENU"
  ln -sf "$KINGBOT_MENU" "${BIN_DIR}/kingbot" >/dev/null 2>&1 || true

  ok "Comandos globales OK."
}

final_clean_screen_and_menu() {
  clear || true
  printf '\033[2J\033[H\033[3J' || true
  printf '\033c' || true
  kingbot || true
}

# ---------------- RUN ----------------
require_root
title

cleanup_vps
ensure_apt_deps
ensure_atd_running
install_node20_if_missing
ensure_data_dir
ensure_system_prompt_file
recreate_db_from_schema

hr
echo -e "${YELLOW}${BOLD}▶ CONFIGURACIÓN${RESET}"
hr

BOT_NAME="$(read_nonempty "Nombre del bot: ")"

GEMINI_API_KEY="$(read_nonempty "Key IA (GEMINI_API_KEY) (VISIBLE): ")"
confirm_visible "GEMINI_API_KEY" "$GEMINI_API_KEY" || die "Cancelado."

MP_ACCESS_TOKEN="$(read_nonempty "Token MP (MP_ACCESS_TOKEN) (VISIBLE): ")"
confirm_visible "MP_ACCESS_TOKEN" "$MP_ACCESS_TOKEN" || die "Cancelado."

BOT_DOMAIN="$(read_nonempty "Dominio (ej bot.interking.online): ")"
HTTPS_PORT="$(read_int_range_default "Puerto HTTPS [443]: " 1 65535 443)"
PLANS_COUNT="$(read_int_range "Cantidad de planes (1 a 6): " 1 6)"

hr
echo -e "${MAGENTA}${BOLD}🧾 Planes${RESET}"
hr

declare -A used_days
for ((i=1; i<=PLANS_COUNT; i++)); do
  echo -e "${CYAN}${BOLD}➡️ Plan ${i}/${PLANS_COUNT}${RESET}"
  while true; do
    d="$(read_int_range "Días: " 1 9999)"
    if [[ -n "${used_days[$d]:-}" ]]; then warn "Día repetido ($d)"; continue; fi
    used_days["$d"]=1
    break
  done
  p="$(read_price "Precio ARS: ")"
  insert_plan "$d" "$p" "$i"
  ok "${d} días → ${p} ARS"
done

save_settings
write_env

hr
warn "Para SSL: Cloudflare en DNS only (gris) durante la emisión."
read -r -p "¿DNS only ahora? (s/n): " CFOK
CFOK="$(echo -n "$CFOK" | tr '[:upper:]' '[:lower:]' | tr -d ' ')"
[[ "$CFOK" == "s" || "$CFOK" == "si" || "$CFOK" == "y" ]] || die "Poné DNS only y reintentá."

issue_cert_alpn_443 "$BOT_DOMAIN"
write_nginx_site "$BOT_DOMAIN" "$HTTPS_PORT"

install_npm_deps_build
fix_sh_permissions
setup_limitador_firewall
create_systemd_services
create_global_commands

final_clean_screen_and_menu
