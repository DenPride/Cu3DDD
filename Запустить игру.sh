#!/usr/bin/env bash
# Локальный запуск «Сапёр 3D».
# Скрипт поднимает мини-сервер только для этой папки и открывает игру в браузере.

set -u

GAME_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PORT_FILE="$GAME_DIR/.server-port"
PID_FILE="$GAME_DIR/.server-pid"
ID_FILE="$GAME_DIR/.game-id"
LOG_FILE="$GAME_DIR/.launcher.log"
OPEN_BROWSER="${MINESWEEPER_OPEN:-1}"
PREFERRED_PORT=8766

show_error() {
  local message="$1"
  printf '%s\n' "$message" >>"$LOG_FILE"
  if command -v zenity >/dev/null 2>&1; then
    zenity --error --title="Сапёр 3D" --text="$message" 2>/dev/null || true
  elif command -v kdialog >/dev/null 2>&1; then
    kdialog --error "$message" 2>/dev/null || true
  fi
}

if [ ! -s "$ID_FILE" ]; then
  python3 -c 'import secrets; print(secrets.token_hex(16))' >"$ID_FILE" 2>/dev/null \
    || date +%s%N >"$ID_FILE"
fi
GAME_ID="$(cat "$ID_FILE" 2>/dev/null || true)"

is_our_server() {
  local port="$1"
  [ -n "$port" ] || return 1
  local response
  response="$(curl -fsS --max-time 1 "http://127.0.0.1:$port/.game-id" 2>/dev/null || true)"
  [ "$response" = "$GAME_ID" ]
}

port_is_free() {
  local port="$1"
  [ -n "$port" ] || return 1
  python3 - "$port" >/dev/null 2>&1 <<'PY'
import socket
import sys

sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
try:
    sock.bind(('127.0.0.1', int(sys.argv[1])))
except OSError:
    sys.exit(1)
finally:
    sock.close()
PY
}

pick_port() {
  local candidate
  for candidate in "${SAVED_PORT:-}" "$PREFERRED_PORT" 8767 8768 8769; do
    [ -n "$candidate" ] || continue
    if port_is_free "$candidate"; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done

  python3 - <<'PY'
import socket

sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
sock.bind(('127.0.0.1', 0))
print(sock.getsockname()[1])
sock.close()
PY
}

URL=""
if [ -f "$PORT_FILE" ]; then
  SAVED_PORT="$(cat "$PORT_FILE" 2>/dev/null || true)"
  if is_our_server "$SAVED_PORT"; then
    URL="http://127.0.0.1:${SAVED_PORT}/cube.html"
  fi
fi

if [ -z "$URL" ]; then
  PORT="$(pick_port)" || PORT=""

  if [ -z "$PORT" ]; then
    show_error "Не удалось подобрать свободный порт для игры."
    exit 1
  fi

  printf '%s\n' "$PORT" >"$PORT_FILE"
  nohup python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "$GAME_DIR" \
    >>"$LOG_FILE" 2>&1 &
  STARTED_PID=$!
  printf '%s\n' "$STARTED_PID" >"$PID_FILE"

  for _ in $(seq 1 50); do
    if is_our_server "$PORT"; then
      URL="http://127.0.0.1:${PORT}/cube.html"
      break
    fi
    sleep 0.1
  done

  if [ -z "$URL" ]; then
    kill "$STARTED_PID" 2>/dev/null || true
    rm -f "$PORT_FILE" "$PID_FILE"
    show_error "Не удалось запустить мини-сервер игры.

Лог: $LOG_FILE"
    exit 1
  fi
fi

if [ "$OPEN_BROWSER" != "0" ]; then
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$URL" >/dev/null 2>&1 &
  elif command -v chromium-browser >/dev/null 2>&1; then
    chromium-browser "$URL" >/dev/null 2>&1 &
  elif command -v yandex-browser-stable >/dev/null 2>&1; then
    yandex-browser-stable "$URL" >/dev/null 2>&1 &
  fi
fi
