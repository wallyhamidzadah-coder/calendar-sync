#!/bin/bash
#
# Entrypoint for the always-on calendar-sync server (com.calendarsync.dev LaunchAgent).
#
# Runs the app in PRODUCTION mode: `next start` serving a prebuilt bundle. This does not
# recompile on requests, holds far less memory, and does not use the Turbopack dev cache,
# so it is dramatically more crash-resistant than `next dev`.
#
# Code changes require a rebuild: run `npm run deploy` (see scripts/deploy.sh). This script
# only builds on its own when there is no build yet, or when a rebuild was explicitly
# requested via the flag file below (the watchdog sets it after a hard restart).
#
set -u

export PATH="/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export NEXT_TELEMETRY_DISABLED=1
export NODE_ENV=production
# Pin the server timezone so date handling is deterministic regardless of the host.
# The Outlook parser converts every event to an explicit zone; if an unknown TZID ever
# slips through it now falls back to UTC (see src/lib/windows-timezones.ts), and pinning
# TZ here means that fallback behaves the same on any machine.
export TZ=UTC
export NODE_OPTIONS="--max-old-space-size=1536"

REPO="/Users/wallyhamidzadah/dev/calendar-sync"
PORT=3000
LOG_DIR="$HOME/Library/Logs/calendar-sync"
REBUILD_FLAG="$LOG_DIR/rebuild-needed.flag"
mkdir -p "$LOG_DIR"
cd "$REPO" || exit 1

ts() { date "+%Y-%m-%d %H:%M:%S"; }
log() { echo "$(ts) serve: $*" >> "$LOG_DIR/dev.log"; }

# 1. Free port 3000 of any leftover listener from a previous (possibly hung) run.
STALE_PIDS="$(lsof -ti tcp:"$PORT" -sTCP:LISTEN 2>/dev/null)"
if [ -n "$STALE_PIDS" ]; then
  log "killing stale listener(s) on :$PORT -> $STALE_PIDS"
  # shellcheck disable=SC2086
  kill -9 $STALE_PIDS 2>/dev/null
  sleep 1
fi
pkill -9 -f "$REPO/node_modules/.bin/next" 2>/dev/null
sleep 1

# 2. Build if there is no usable build, or if a rebuild was explicitly requested.
NEED_BUILD=0
if [ ! -f "$REPO/.next/BUILD_ID" ]; then
  log "no existing build found"
  NEED_BUILD=1
fi
if [ -f "$REBUILD_FLAG" ]; then
  log "rebuild flag present"
  NEED_BUILD=1
fi

if [ "$NEED_BUILD" -eq 1 ]; then
  log "running next build ..."
  if npm run build >> "$LOG_DIR/build.log" 2>&1; then
    log "build succeeded"
    rm -f "$REBUILD_FLAG"
  else
    log "build FAILED (see build.log)"
    if [ -f "$REPO/.next/BUILD_ID" ]; then
      log "serving the previous build instead"
      rm -f "$REBUILD_FLAG"
    else
      log "no previous build to fall back on - exiting so launchd retries"
      exit 1
    fi
  fi
fi

log "starting next start on :$PORT"
exec npm run start -- -p "$PORT" -H localhost
