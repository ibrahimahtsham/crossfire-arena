#!/usr/bin/env bash
# Deploys crossfire-arena on this machine: pulls latest code, rebuilds the
# docker container, and (re)starts a single ngrok tunnel pointing at it.
#
# Usage: ./deploy.sh          (pulls latest git changes first)
#        ./deploy.sh --no-pull (skip git pull, just rebuild/redeploy)

set -euo pipefail
cd "$(dirname "$0")"

HOST_PORT="${HOST_PORT:-8082}"
export HOST_PORT
NGROK_LOG="ngrok-crossfire-arena.log"
NGROK_PID_FILE=".ngrok-crossfire-arena.pid"

if [[ "${1:-}" != "--no-pull" ]]; then
  echo "==> Pulling latest code"
  git pull --ff-only
else
  echo "==> Skipping git pull (--no-pull)"
fi

if [[ ! -f .env ]]; then
  echo "==> No .env found — creating one from .env.example"
  cp .env.example .env
  echo "    !! Edit .env and set a real ADMIN_PASSWORD before trusting /admin !!"
fi

echo "==> Stopping any previous container for this app"
sudo docker compose down --remove-orphans || true

echo "==> Building and starting the container (host port $HOST_PORT)"
sudo --preserve-env=HOST_PORT docker compose up -d --build

echo "==> Waiting for the app to respond on port $HOST_PORT"
ready=false
for _ in $(seq 1 30); do
  if curl -fs "http://127.0.0.1:${HOST_PORT}/healthz" >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 1
done
if [[ "$ready" != "true" ]]; then
  echo "!! App did not become healthy in time. Check: sudo docker compose logs"
  exit 1
fi
echo "    app is up."

echo "==> Stopping any existing ngrok agent (free tier allows only one tunnel)"
if pgrep -f "ngrok http" >/dev/null 2>&1; then
  pkill -f "ngrok http"
  sleep 1
fi

echo "==> Starting ngrok tunnel -> localhost:$HOST_PORT"
nohup ngrok http "$HOST_PORT" --log=stdout > "$NGROK_LOG" 2>&1 &
echo $! > "$NGROK_PID_FILE"

echo "==> Waiting for ngrok to report a public URL"
PUBLIC_URL=""
for _ in $(seq 1 20); do
  PUBLIC_URL=$(curl -s http://127.0.0.1:4040/api/tunnels \
    | grep -o '"public_url":"[^"]*"' \
    | head -n1 \
    | cut -d'"' -f4 || true)
  if [[ -n "$PUBLIC_URL" ]]; then
    break
  fi
  sleep 1
done

if [[ -z "$PUBLIC_URL" ]]; then
  echo "!! Could not read the ngrok public URL — check $NGROK_LOG"
  exit 1
fi

echo ""
echo "=================================================="
echo "  Game  : $PUBLIC_URL"
echo "  Admin : $PUBLIC_URL/admin"
echo "=================================================="
echo ""
sudo docker compose ps
