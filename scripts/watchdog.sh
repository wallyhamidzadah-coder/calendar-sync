#!/bin/bash
#
# Health watchdog for calendar-sync (com.calendarsync.watchdog LaunchAgent, runs every 60s).
#
# KeepAlive on com.calendarsync.dev only restarts the server if the process EXITS.
# It does nothing when `next dev` is still running but wedged (the iCloud-era failure
# mode, and any future hang). This script catches that: if the app does not answer a
# plain HTTP request, it force-restarts the dev LaunchAgent.
#
set -u

export PATH="/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"

REPO="/Users/wallyhamidzadah/dev/calendar-sync"
URL="http://localhost:3000/"
LOG_DIR="$HOME/Library/Logs/calendar-sync"
LOG="$LOG_DIR/watchdog.log"
FAILFILE="$LOG_DIR/watchdog.failcount"
UID_NUM="$(id -u)"
LABEL="com.calendarsync.dev"

mkdir -p "$LOG_DIR"
ts() { date "+%Y-%m-%d %H:%M:%S"; }

# Keep the LaunchAgent logs from growing forever - rotate any that pass ~5 MB.
for f in "$LOG_DIR"/dev.log "$LOG_DIR"/dev-error.log "$LOG_DIR"/watchdog.log; do
  [ -f "$f" ] || continue
  size=$(stat -f%z "$f" 2>/dev/null || echo 0)
  if [ "$size" -gt 5242880 ]; then
    mv -f "$f" "$f.1"
  fi
done

# Two probes 6s apart - tolerate a single slow compile without restarting.
healthy() {
  curl -fsS -o /dev/null --max-time 12 "$URL" && return 0
  sleep 6
  curl -fsS -o /dev/null --max-time 12 "$URL" && return 0
  return 1
}

if healthy; then
  # Recovered / fine - reset the counter, stay quiet.
  [ -f "$FAILFILE" ] && rm -f "$FAILFILE"
  exit 0
fi

FAILS=0
[ -f "$FAILFILE" ] && FAILS="$(cat "$FAILFILE" 2>/dev/null || echo 0)"
FAILS=$((FAILS + 1))
echo "$FAILS" > "$FAILFILE"

echo "$(ts) watchdog: no response from $URL (consecutive failure #$FAILS)" >> "$LOG"

# First failed check: just note it - could be a one-off compile stall or a reboot in progress.
if [ "$FAILS" -lt 2 ]; then
  exit 0
fi

# 2+ consecutive failures -> treat as wedged. Clear turbopack cache and force a restart.
echo "$(ts) watchdog: restarting $LABEL (clearing turbopack dev cache first)" >> "$LOG"
touch "$LOG_DIR/turbopack-corrupt.flag"
rm -rf "$REPO/.next/dev/cache" 2>/dev/null

# Kill whatever is on the port so the restart binds :3000 cleanly.
STALE_PIDS="$(lsof -ti tcp:3000 -sTCP:LISTEN 2>/dev/null)"
# shellcheck disable=SC2086
[ -n "$STALE_PIDS" ] && kill -9 $STALE_PIDS 2>/dev/null

launchctl kickstart -k "gui/$UID_NUM/$LABEL" >> "$LOG" 2>&1
echo "$(ts) watchdog: kickstart issued" >> "$LOG"

# Reset the counter - give the fresh server a full cycle before judging it again.
rm -f "$FAILFILE"
exit 0
