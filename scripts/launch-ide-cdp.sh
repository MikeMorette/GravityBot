#!/usr/bin/env bash
set -euo pipefail

CDP_PORT="${CDP_PORT:-9334}"
APP_NAME="Antigravity IDE"

echo "Launching ${APP_NAME} with Chrome DevTools Protocol on 127.0.0.1:${CDP_PORT}..."

if pgrep -f "Antigravity IDE.app" >/dev/null 2>&1; then
  echo "Notice: ${APP_NAME} appears to be running already."
  echo "If CDP is not responding on port ${CDP_PORT}, quit ${APP_NAME} (Cmd+Q) and rerun this script."
fi

open -a "${APP_NAME}" --args "--remote-debugging-port=${CDP_PORT}"

for _ in $(seq 1 20); do
  if curl -sS --max-time 1 "http://127.0.0.1:${CDP_PORT}/json/version" >/dev/null 2>&1; then
    echo "CDP is ready at http://127.0.0.1:${CDP_PORT}"
    echo "In Telegram, run: /cdp on"
    exit 0
  fi
  sleep 0.5
done

echo "Warning: CDP port ${CDP_PORT} did not respond within 10s."
echo "Make sure ${APP_NAME} was fully quit before relaunching with --remote-debugging-port=${CDP_PORT}."
exit 1
