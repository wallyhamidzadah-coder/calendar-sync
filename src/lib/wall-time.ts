/**
 * Helpers for the wall-clock time strings the event form produces.
 *
 * `<input type="datetime-local">` yields a zoneless string like "2026-09-09T14:00"
 * meaning "2pm in whatever timezone the user is looking at". Passing that through
 * `new Date(...)` on the server resolves it against the *server's* timezone, so the
 * result depends on how the host is configured (and broke when serve.sh pinned
 * TZ=UTC). Instead we keep the wall time as-is and let Google Calendar convert it
 * using an explicit IANA zone.
 */

/** Normalise a datetime-local value to "YYYY-MM-DDTHH:MM:SS" with no timezone. */
export function toWallTimeString(input: string): string {
  const m = String(input)
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) {
    throw new Error(`Not a datetime-local value: ${JSON.stringify(input)}`);
  }
  const [, y, mo, d, h, mi, s] = m;
  return `${y}-${mo}-${d}T${h}:${mi}:${s ?? "00"}`;
}

/** Wall-clock parts of a datetime-local value, for arithmetic that must stay zone-free. */
export function wallTimeParts(input: string) {
  const iso = toWallTimeString(input);
  return {
    year: Number(iso.slice(0, 4)),
    month: Number(iso.slice(5, 7)),
    day: Number(iso.slice(8, 10)),
    hour: Number(iso.slice(11, 13)),
    minute: Number(iso.slice(14, 16)),
    second: Number(iso.slice(17, 19)),
  };
}

/** Milliseconds between two datetime-local values (offset cancels out, so this is safe). */
export function wallTimeDurationMs(start: string, end: string): number {
  return Date.parse(`${toWallTimeString(end)}Z`) - Date.parse(`${toWallTimeString(start)}Z`);
}

/** Replace the time-of-day of a "YYYY-MM-DD..." date with the given wall clock time. */
export function withWallClock(
  datePart: string,
  parts: { hour: number; minute: number; second: number }
): string {
  const day = datePart.slice(0, 10);
  const p2 = (n: number) => String(n).padStart(2, "0");
  return `${day}T${p2(parts.hour)}:${p2(parts.minute)}:${p2(parts.second)}`;
}

/** Add a millisecond duration to a zoneless wall-time string, returning a zoneless string. */
export function addWallMs(wall: string, ms: number): string {
  const base = Date.parse(`${toWallTimeString(wall)}Z`);
  return new Date(base + ms).toISOString().slice(0, 19);
}

const IANA_RE = /^[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+$/;

/** Accept a client-supplied IANA zone only if it looks like one and Intl agrees. */
export function sanitizeTimeZone(tz: unknown): string | undefined {
  if (typeof tz !== "string" || !IANA_RE.test(tz)) return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return undefined;
  }
}
