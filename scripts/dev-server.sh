#!/bin/bash
#
# Entrypoint for the always-on calendar-sync dev server (com.calendarsync.dev LaunchAgent).
#
# Wraps `npm run dev` with the cleanup that stops the two failure modes we have hit:
#   1. a previous next-dev process still holding :3000, so the new one silently
#      falls back to :3001 and the app "disappears" from localhost:3000
#   2. a stale/corrupt Turbopack dev cache that wedges startup
#
set -u

export PATH="/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export NEXT_TELEMETRY_DISABLED=1
# 8 GB machine - cap Node's heap so a leak trips a fast restart instead of swap death.
export NODE_OPTIONS="--max-old-space-size=2048"

REPO="/Users/wallyhamidzadah/dev/calendar-sync"
PORT=3000
LOG_DIR="$HOME/Library/Logs/calendar-sync"
mkdir -p "$LOG_DIR"
cd "$REPO" || exit 1

ts() { date "+%Y-%m-%d %H:%M:%S"; }

# 1. Free port 3000 - kill any leftover listener from a previous (possibly hung) run.
STALE_PIDS="$(lsof -ti tcp:"$PORT" -sTCP:LISTEN 2>/dev/null)"
if [ -n "$STALE_PIDS" ]; then
  echo "$(ts) dev-server: killing stale listener(s) on :$PORT -> $STALE_PIDS" >> "$LOG_DIR/dev.log"
  # shellcheck disable=SC2086
  kill -9 $STALE_PIDS 2>/dev/null
  sleep 1
fi

# Also sweep orphaned next workers for this repo that are not attached to the port.
pkill -9 -f "$REPO/node_modules/.bin/next" 2>/dev/null
pkill -9 -f "next-server .*calendar-sync" 2>/dev/null
sleep 1

# 2. If the last run left a Turbopack error marker, wipe the dev cache so we start clean.
if [ -f "$LOG_DIR/turbopack-corrupt.flag" ]; then
  echo "$(ts) dev-server: turbopack-corrupt.flag set, clearing .next/dev/cache" >> "$LOG_DIR/dev.log"
  rm -rf "$REPO/.next/dev/cache"
  rm -f "$LOG_DIR/turbopack-corrupt.flag"
fi

echo "$(ts) dev-server: starting next dev on :$PORT" >> "$LOG_DIR/dev.log"
exec npm run dev
