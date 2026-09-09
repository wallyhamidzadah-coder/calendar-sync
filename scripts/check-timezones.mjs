/**
 * Regression guard for Outlook-feed timezone handling.
 *
 * The bug this locks down: an Outlook .ics invite carrying a Windows zone name that was
 * not in our map ("GMT Standard Time") fell through to a server-local `new Date(...)`,
 * shifting the event by 8 hours (10am Pacific showed as 6pm). See src/lib/windows-timezones.ts.
 *
 * Run: node scripts/check-timezones.mjs   (wired into scripts/deploy.sh)
 */
import { resolveTimeZone } from "../src/lib/windows-timezones.ts";

let failed = 0;
const check = (name, cond) => {
  if (cond) {
    console.log(`  ok   ${name}`);
  } else {
    console.error(`  FAIL ${name}`);
    failed++;
  }
};

// --- zone resolution -------------------------------------------------------
check(
  'resolves "GMT Standard Time" -> Europe/London',
  resolveTimeZone("GMT Standard Time").iana === "Europe/London"
);
check(
  'resolves "Pacific Standard Time" -> America/Los_Angeles',
  resolveTimeZone("Pacific Standard Time").iana === "America/Los_Angeles"
);
check(
  'resolves "Eastern Standard Time" -> America/New_York',
  resolveTimeZone("Eastern Standard Time").iana === "America/New_York"
);
check(
  "passes through a real IANA zone unchanged",
  resolveTimeZone("America/Chicago").iana === "America/Chicago" &&
    resolveTimeZone("America/Chicago").ok === true
);
check(
  "flags an unknown zone (ok:false) and falls back to UTC, never server-local",
  (() => {
    const r = resolveTimeZone("Totally Made Up Standard Time");
    return r.ok === false && r.iana === "Etc/UTC";
  })()
);
check(
  "empty TZID -> UTC, ok:true, input null",
  (() => {
    const r = resolveTimeZone("");
    return r.ok === true && r.iana === "Etc/UTC" && r.input === null;
  })()
);

// --- every mapped zone must be one Intl actually accepts ------------------
{
  const { WINDOWS_TZ_TO_IANA } = await import("../src/lib/windows-timezones.ts");
  let bad = [];
  for (const [win, iana] of Object.entries(WINDOWS_TZ_TO_IANA)) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: iana });
    } catch {
      bad.push(`${win} -> ${iana}`);
    }
  }
  check(`all ${Object.keys(WINDOWS_TZ_TO_IANA).length} mapped zones are valid IANA ids`, bad.length === 0);
  if (bad.length) console.error("    " + bad.join("\n    "));
}

// --- end-to-end: the real Taylor Perry invite ---------------------------
// ICS said: DTSTART;TZID=GMT Standard Time:20260908T180000
// GMT Standard Time = Europe/London, on BST (UTC+1) in September => 17:00Z => 10am Pacific.
{
  const zone = resolveTimeZone("GMT Standard Time").iana;
  const asIfUtc = Date.UTC(2026, 8, 8, 18, 0, 0);
  // offset of that zone at that instant
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(asIfUtc));
  const g = (t) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  const offset = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second")) - asIfUtc;
  const actualUtc = new Date(asIfUtc - offset);
  check(
    "Taylor Perry invite resolves to 17:00Z (10am Pacific), not 01:00Z next day",
    actualUtc.toISOString() === "2026-09-08T17:00:00.000Z"
  );
}

// --- wall-time helpers for event create/update ------------------------
{
  const wt = await import("../src/lib/wall-time.ts");
  check(
    'toWallTimeString keeps the wall clock and drops any zone ("2pm" stays "2pm")',
    wt.toWallTimeString("2026-09-09T14:00") === "2026-09-09T14:00:00" &&
      wt.toWallTimeString("2026-09-09T14:00:00.000Z") === "2026-09-09T14:00:00"
  );
  check(
    "wallTimeDurationMs ignores the offset (30 min stays 30 min)",
    wt.wallTimeDurationMs("2026-09-09T14:00", "2026-09-09T14:30") === 30 * 60 * 1000
  );
  check(
    "withWallClock swaps time of day onto a series master date",
    wt.withWallClock("2026-11-02T10:00:00-08:00", { hour: 9, minute: 15, second: 0 }) ===
      "2026-11-02T09:15:00"
  );
  check(
    "sanitizeTimeZone accepts a real IANA zone and rejects junk",
    wt.sanitizeTimeZone("America/Los_Angeles") === "America/Los_Angeles" &&
      wt.sanitizeTimeZone("Pacific Standard Time") === undefined &&
      wt.sanitizeTimeZone("'; DROP TABLE") === undefined
  );
}

console.log("");
if (failed) {
  console.error(`timezone check: ${failed} failure(s)`);
  process.exit(1);
}
console.log("timezone check: all passed");
