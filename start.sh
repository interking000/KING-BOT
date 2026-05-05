#!/usr/bin/env bash
set -euo pipefail

echo "══════════════════════════════════"
echo "👑 KING•BOT START (AUTO QR / SYSTEMD)"
echo "══════════════════════════════════"

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT_DIR"

SESSION_DIR="$ROOT_DIR/session"
mkdir -p "$SESSION_DIR"

has_session() {
  if [[ -s "$SESSION_DIR/creds.json" ]]; then
    return 0
  fi

  if find "$SESSION_DIR" -maxdepth 2 -type f -name "*creds*.json" -size +10c | grep -q .; then
    return 0
  fi

  return 1
}

echo "🔄 Reiniciando kingbot-api..."
systemctl restart kingbot-api || {
  echo "❌ No se pudo reiniciar kingbot-api"
  systemctl status kingbot-api --no-pager -l || true
  exit 1
}

echo "⏳ Esperando API en 127.0.0.1:3000..."
for i in {1..80}; do
  if ss -ltn | grep -q ':3000'; then
    echo "✅ kingbot-api activo"
    break
  fi
  sleep 0.25
done

if ! ss -ltn | grep -q ':3000'; then
  echo "❌ kingbot-api NO respondió en 3000 (timeout)"
  systemctl status kingbot-api --no-pager -l || true
  exit 1
fi

echo "🧹 Limpiando dist/..."
rm -rf dist
mkdir -p dist

echo "🔧 Compilando TypeScript..."
npx tsc -p "$ROOT_DIR/tsconfig.json" --pretty false || {
  echo "❌ Error en compilación"
  exit 1
}

if [[ ! -f "$ROOT_DIR/dist/index.js" ]]; then
  echo "❌ dist/index.js no existe"
  exit 1
fi

if [[ ! -d "$ROOT_DIR/dist/plugins" ]]; then
  echo "❌ dist/plugins no existe (no se compilaron plugins)"
  exit 1
fi

TOTAL_PLUGINS="$(find "$ROOT_DIR/dist/plugins" -type f -name "*.js" | wc -l | tr -d ' ')"
SUB_PLUGINS="$(find "$ROOT_DIR/dist/plugins" -mindepth 2 -type f -name "*.js" | wc -l | tr -d ' ')"

if [[ "$TOTAL_PLUGINS" -eq 0 ]]; then
  echo "❌ No hay plugins compilados en dist/plugins"
  exit 1
fi

echo "📦 Plugins detectados: $TOTAL_PLUGINS"
echo "📂 Plugins en subcarpetas: $SUB_PLUGINS"
echo "📁 SESSION_DIR: $SESSION_DIR"

if has_session; then
  echo "✅ Sesión detectada en session/. Modo PRODUCCIÓN → systemd"
  echo "🚀 Reiniciando kingbot-bot..."
  systemctl restart kingbot-bot || {
    echo "❌ No se pudo reiniciar kingbot-bot"
    systemctl status kingbot-bot --no-pager -l || true
    exit 1
  }
  echo "✅ KING•BOT ONLINE (systemd)"
  echo "🧾 Logs: journalctl -u kingbot-bot -f"
  exit 0
fi

echo "⚠️ No hay sesión detectada en session/. Modo LOGIN → foreground (QR visible)"
echo "🛑 Deteniendo servicio kingbot-bot por si estaba corriendo..."
systemctl stop kingbot-bot 2>/dev/null || true

echo "🚀 Ejecutando BOT en foreground..."
exec node "$ROOT_DIR/dist/index.js"
