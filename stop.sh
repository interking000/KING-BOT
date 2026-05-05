#!/usr/bin/env bash
set -euo pipefail
ROOT="/root/KING-BOT"
echo "🛑 Deteniendo..."
systemctl stop kingbot-bot >/dev/null 2>&1 || true
systemctl stop kingbot-api >/dev/null 2>&1 || true
pkill -f "$ROOT/dist/index.js" 2>/dev/null || true
pkill -f "$ROOT/api.mjs" 2>/dev/null || true
echo "✅ OK"
