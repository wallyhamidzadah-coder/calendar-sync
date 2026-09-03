#!/bin/bash
#
# Health watchdog for calendar-sync (com.calendarsync.watchdog LaunchAgent, runs every 60s).
#
# KeepAlive on com.calendarsync.dev only restarts the server if the process EXITS. It does
# nothing when the server is still running but wedged. This script catches that: if the app
# does not answer a plain HTTP request, it force-restarts the server, and if that does not
# help it forces a full rebuild on the next restart.
#
set -u

export PATH="/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"

REPO="/Users/wallyhamidzadah/dev/calendar-sync"
URL="http://localhost:3000/"
LOG_DIR="$HOME/Library/Logs/calendar-sync"
LOG="$LOG_DIR/watchdog.log"
FAILFILE="$LOG_DIR/watchdog.failcount"
REBUILD_FLAG="$LOG_DIR/rebuild-needed.flag"
UID_NUM="$(id -u)"
LABEL="com.calendarsync.dev"

mkdir -p "$LOG_DIR"
ts() { date "+%Y-%m-%d %H:%M:%S"; }

# Keep the LaunchAgent logs from growing forever - rotate any that pass ~5 MB.
for f in "$LOG_DIR"/dev.log "$LOG_DIR"/dev-error.log "$LOG_DIR"/watchdog.log "$LOG_DIR"/build.log; do
  [ -f "$f" ] || continue
  size=$(stat -f%z "$f" 2>/dev/null || echo 0)
  [ "$size" -gt 5242880 ] && mv -f "$f" "$f.1"
done

# Two probes 3s apart - tolerate a single blip without restarting.
healthy() {
  curl -fsS -o /dev/null --max-time 8 "$URL" && return 0
  sleep 3
  curl -fsS -o /dev/null --max-time 8 "$URL" && return 0
  return 1
}

if healthy; then
  [ -f "$FAILFILE" ] && rm -f "$FAILFILE"
  exit 0
fi

FAILS=0
[ -f "$FAILFILE" ] && FAILS="$(cat "$FAILFILE" 2>/dev/null || echo 0)"
FAILS=$((FAILS + 1))
echo "$FAILS" > "$FAILFILE"
echo "$(ts) watchdog: no response from $URL (consecutive failure #$FAILS)" >> "$LOG"

# 1 failed check: just note it. Could be a one-off, a reboot, or a deploy in progress.
[ "$FAILS" -lt 2 ] && exit 0

# 4+ consecutive failures: a plain restart already failed once. Force a rebuild this time,
# in case the build on disk is corrupt.
if [ "$FAILS" -ge 4 ]; then
  echo "$(ts) watchdog: still down after a restart - forcing a rebuild" >> "$LOG"
  touch "$REBUILD_FLAG"
fi

echo "$(ts) watchdog: restarting $LABEL" >> "$LOG"

# Free the port so the restart binds :3000 cleanly.
STALE_PIDS="$(lsof -ti tcp:3000 -sTCP:LISTEN 2>/dev/null)"
# shellcheck disable=SC2086
[ -n "$STALE_PIDS" ] && kill -9 $STALE_PIDS 2>/dev/null

launchctl kickstart -k "gui/$UID_NUM/$LABEL" >> "$LOG" 2>&1
echo "$(ts) watchdog: kickstart issued" >> "$LOG"
exit 0
