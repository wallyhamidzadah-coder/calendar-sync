import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import {
  toWallTimeString,
  wallTimeParts,
  wallTimeDurationMs,
  withWallClock,
  addWallMs,
  sanitizeTimeZone,
} from '@/lib/wall-time';

async function getFreshAccessToken() {
  const tokenPath = path.join(process.cwd(), '.tokens.json');
  let tokens = JSON.parse(fs.readFileSync(tokenPath, 'utf-8'));

  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;

  const refreshRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId!,
      client_secret: clientSecret!,
      refresh_token: tokens.refresh_token,
      grant_type: 'refresh_token',
    }),
  });

  if (refreshRes.ok) {
    const refreshed = await refreshRes.json();
    tokens = { ...tokens, ...refreshed };
    fs.writeFileSync(tokenPath, JSON.stringify(tokens, null, 2));
  }

  return tokens.access_token;
}

// PATCH leaves out-of-body fields alone, so clearing the color has to be explicit.
// Use '' rather than null: Google rejects null ("Required") on an event with no color.
function colorPatchFor(customColor: unknown) {
  return {
    private: {
      customColor:
        typeof customColor === 'string' && customColor.trim().length > 0
          ? customColor.trim()
          : '',
    },
  };
}

function extendedPropertiesFor(customColor: unknown) {
  return typeof customColor === 'string' && customColor.trim().length > 0
    ? { private: { customColor: customColor.trim() } }
    : undefined;
}

// Truncates an RRULE line's UNTIL/COUNT and appends a new UNTIL at `until`.
function truncateRRule(rruleLine: string, until: Date): string {
  const untilStr = until.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  const parts = rruleLine
    .replace(/^RRULE:/, '')
    .split(';')
    .filter((p) => !p.startsWith('UNTIL=') && !p.startsWith('COUNT='));
  parts.push(`UNTIL=${untilStr}`);
  return `RRULE:${parts.join(';')}`;
}

async function fetchEvent(accessToken: string, id: string) {
  const res = await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events/${id}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(errText);
  }
  return res.json();
}

// All materialized occurrences of a recurring event, per Google (respects the
// series' own COUNT/UNTIL/exceptions) — used to figure out how many
// occurrences remain when splitting off a continuation series.
async function fetchInstances(accessToken: string, seriesId: string) {
  const items: any[] = [];
  let pageToken: string | undefined;

  do {
    const params = new URLSearchParams({ maxResults: '2500' });
    if (pageToken) params.set('pageToken', pageToken);
    const res = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events/${seriesId}/instances?${params.toString()}`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(errText);
    }
    const data = await res.json();
    items.push(...(data.items || []));
    pageToken = data.nextPageToken;
  } while (pageToken);

  return items;
}

// Builds the continuation series' RRULE so it keeps the original series'
// bound instead of silently becoming unbounded. An UNTIL-bounded series
// keeps the same absolute UNTIL (it still applies from the new start date).
// A COUNT-bounded series gets a recomputed COUNT reflecting how many
// occurrences are actually left from the split point onward, using Google's
// own materialized instance list rather than reimplementing RRULE math.
async function buildContinuationRRule(
  accessToken: string,
  seriesId: string,
  rruleLine: string,
  originalStart: string
): Promise<string> {
  const body = rruleLine.replace(/^RRULE:/, '');
  if (/(^|;)UNTIL=/.test(body)) {
    return rruleLine;
  }

  const countMatch = body.match(/(^|;)COUNT=(\d+)/);
  if (!countMatch) {
    return rruleLine;
  }

  const instances = await fetchInstances(accessToken, seriesId);
  const splitTime = new Date(originalStart).getTime();
  const index = instances.findIndex((inst: any) => {
    const instStart = inst.start?.dateTime || inst.start?.date;
    return instStart && new Date(instStart).getTime() === splitTime;
  });

  const remaining = index >= 0 ? instances.length - index : 1;
  const parts = body.split(';').filter((p) => !p.startsWith('COUNT='));
  parts.push(`COUNT=${Math.max(remaining, 1)}`);
  return `RRULE:${parts.join(';')}`;
}

async function updateAllInSeries(params: {
  accessToken: string;
  seriesId: string;
  summary: string;
  start: string;
  end: string;
  location?: string;
  customColor?: string;
  timeZone?: string;
}) {
  const { accessToken, seriesId, summary, start, end, location, customColor, timeZone } = params;

  const master = await fetchEvent(accessToken, seriesId);
  const masterStartStr = master.start?.dateTime || master.start?.date;
  if (!masterStartStr) {
    return NextResponse.json({ error: 'Series has no start time' }, { status: 400 });
  }

  // Keep the master's start date, swap in the new wall-clock time of day. All maths
  // here is on zoneless wall time so it never depends on the server's timezone; Google
  // resolves the instant using the series' own zone.
  const zone = master.start?.timeZone || timeZone || 'Etc/UTC';
  const durationMs = wallTimeDurationMs(start, end);
  const adjustedStart = withWallClock(masterStartStr, wallTimeParts(start));
  const adjustedEnd = addWallMs(adjustedStart, durationMs);

  const calRes = await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events/${seriesId}`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        summary,
        location: location || '',
        start: { dateTime: adjustedStart, timeZone: zone },
        end: { dateTime: adjustedEnd, timeZone: zone },
        extendedProperties: colorPatchFor(customColor),
      }),
    }
  );

  if (!calRes.ok) {
    const errText = await calRes.text();
    return NextResponse.json(
      { error: 'Failed to update series', detail: errText },
      { status: 500 }
    );
  }

  const updated = await calRes.json();
  return NextResponse.json({ status: 'success', event: updated });
}

async function updateFollowingInSeries(params: {
  accessToken: string;
  seriesId: string;
  originalStart: string;
  summary: string;
  start: string;
  end: string;
  location?: string;
  customColor?: string;
  timeZone?: string;
}) {
  const { accessToken, seriesId, originalStart, summary, start, end, location, customColor, timeZone } =
    params;

  const master = await fetchEvent(accessToken, seriesId);
  const recurrence: string[] = Array.isArray(master.recurrence) ? master.recurrence : [];
  const rruleLine = recurrence.find((r: string) => r.startsWith('RRULE:'));
  if (!rruleLine) {
    return NextResponse.json({ error: 'Series has no recurrence rule' }, { status: 400 });
  }

  // Figure out the continuation's bound before truncating the master, since
  // truncating changes what /instances would report afterward.
  const continuationRRule = await buildContinuationRRule(
    accessToken,
    seriesId,
    rruleLine,
    originalStart
  );

  // End the original series the instant before this occurrence.
  const splitPoint = new Date(new Date(originalStart).getTime() - 1000);
  const truncatedRRule = truncateRRule(rruleLine, splitPoint);

  const patchRes = await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events/${seriesId}`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ recurrence: [truncatedRRule] }),
    }
  );

  if (!patchRes.ok) {
    const errText = await patchRes.text();
    return NextResponse.json(
      { error: 'Failed to truncate original series', detail: errText },
      { status: 500 }
    );
  }

  const newRecurrence = [continuationRRule];

  const createRes = await fetch(
    // Without these two parameters Google drops the meeting link and attachments.
    'https://www.googleapis.com/calendar/v3/calendars/primary/events?conferenceDataVersion=1&supportsAttachments=true',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        summary,
        location: location || undefined,
        start: {
          dateTime: toWallTimeString(start),
          timeZone: master.start?.timeZone || timeZone || 'Etc/UTC',
        },
        end: {
          dateTime: toWallTimeString(end),
          timeZone: master.end?.timeZone || master.start?.timeZone || timeZone || 'Etc/UTC',
        },
        recurrence: newRecurrence,
        description: master.description,
        attendees: master.attendees,
        reminders: master.reminders,
        conferenceData: master.conferenceData,
        attachments: master.attachments,
        colorId: master.colorId,
        visibility: master.visibility,
        transparency: master.transparency,
        guestsCanModify: master.guestsCanModify,
        guestsCanInviteOthers: master.guestsCanInviteOthers,
        guestsCanSeeOtherGuests: master.guestsCanSeeOtherGuests,
        extendedProperties: extendedPropertiesFor(customColor),
      }),
    }
  );

  if (!createRes.ok) {
    const errText = await createRes.text();
    return NextResponse.json(
      { error: 'Failed to create continuation series', detail: errText },
      { status: 500 }
    );
  }

  const created = await createRes.json();
  return NextResponse.json({ status: 'success', event: created });
}

export async function PUT(req: Request) {
  const tokenPath = path.join(process.cwd(), '.tokens.json');

  if (!fs.existsSync(tokenPath)) {
    return NextResponse.json(
      { error: 'No tokens found. Visit /api/google/login first.' },
      { status: 401 }
    );
  }

  const body = await req.json();
  const { id, summary, start, end, location, customColor, scope, seriesId, originalStart } = body;
  const timeZone = sanitizeTimeZone(body.timeZone);

  if (!id || !summary || !start || !end) {
    return NextResponse.json(
      { error: 'Missing required fields: id, summary, start, end' },
      { status: 400 }
    );
  }

  const accessToken = await getFreshAccessToken();

  try {
    if (scope === 'all' && typeof seriesId === 'string' && seriesId) {
      return await updateAllInSeries({
        accessToken,
        seriesId,
        summary,
        start,
        end,
        location,
        customColor,
        timeZone,
      });
    }

    if (
      scope === 'following' &&
      typeof seriesId === 'string' &&
      seriesId &&
      typeof originalStart === 'string' &&
      originalStart
    ) {
      return await updateFollowingInSeries({
        accessToken,
        seriesId,
        originalStart,
        summary,
        start,
        end,
        location,
        customColor,
        timeZone,
      });
    }
  } catch (err: any) {
    return NextResponse.json(
      { error: 'Failed to load recurring series', detail: err?.message },
      { status: 500 }
    );
  }

  const calRes = await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events/${id}`,
    {
      // PATCH, not PUT: PUT replaces the event and erases description, guests and reminders.
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        summary,
        location: location || '',
        // date: null lets an all-day event become a timed one.
        start: { date: null, dateTime: toWallTimeString(start), timeZone: timeZone || 'Etc/UTC' },
        end: { date: null, dateTime: toWallTimeString(end), timeZone: timeZone || 'Etc/UTC' },
        extendedProperties: colorPatchFor(customColor),
      }),
    }
  );

  if (!calRes.ok) {
    const errText = await calRes.text();
    return NextResponse.json(
      { error: 'Failed to update event', detail: errText },
      { status: 500 }
    );
  }

  const updated = await calRes.json();
  return NextResponse.json({ status: 'success', event: updated });
}
