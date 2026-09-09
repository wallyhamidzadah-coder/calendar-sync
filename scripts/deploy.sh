#!/bin/bash
#
# Rebuild the app and restart the always-on server. Run this after you change the code:
#
#   npm run deploy
#
# The currently running server keeps serving the old build until the build succeeds, so a
# broken build never takes the app down - you just get an error here and the old version
# stays live.
#
set -u

export PATH="/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export NEXT_TELEMETRY_DISABLED=1

REPO="/Users/wallyhamidzadah/dev/calendar-sync"
LABEL="com.calendarsync.dev"
UID_NUM="$(id -u)"
cd "$REPO" || exit 1

echo "Checking timezone handling ..."
if ! node scripts/check-timezones.mjs; then
  echo
  echo "TIMEZONE CHECK FAILED - the running app was left untouched. Fix src/lib/windows-timezones.ts and rerun."
  exit 1
fi

echo "Building ..."
if ! npm run build; then
  echo
  echo "BUILD FAILED - the running app was left untouched. Fix the errors above and rerun."
  exit 1
fi

echo
echo "Build OK. Restarting $LABEL ..."
launchctl kickstart -k "gui/$UID_NUM/$LABEL" >/dev/null 2>&1

# Wait for it to come back.
for i in $(seq 1 30); do
  if curl -fsS -o /dev/null --max-time 5 http://localhost:3000/ 2>/dev/null; then
    echo "App is back up at http://localhost:3000/  (took ~$((i * 2))s)"
    exit 0
  fi
  sleep 2
done

echo "App did not respond within 60s - check ~/Library/Logs/calendar-sync/dev.log"
exit 1
