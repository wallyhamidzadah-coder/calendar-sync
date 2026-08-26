import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';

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

// Strips UNTIL/COUNT so a continued series doesn't inherit the old series' end.
function stripRRuleEnd(rruleLine: string): string {
  const parts = rruleLine
    .replace(/^RRULE:/, '')
    .split(';')
    .filter((p) => !p.startsWith('UNTIL=') && !p.startsWith('COUNT='));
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

async function updateAllInSeries(params: {
  accessToken: string;
  seriesId: string;
  summary: string;
  start: string;
  end: string;
  location?: string;
  customColor?: string;
}) {
  const { accessToken, seriesId, summary, start, end, location, customColor } = params;

  const master = await fetchEvent(accessToken, seriesId);
  const masterStartStr = master.start?.dateTime || master.start?.date;
  if (!masterStartStr) {
    return NextResponse.json({ error: 'Series has no start time' }, { status: 400 });
  }

  const newStart = new Date(start);
  const newEnd = new Date(end);
  const durationMs = newEnd.getTime() - newStart.getTime();

  const adjustedStart = new Date(masterStartStr);
  adjustedStart.setHours(
    newStart.getHours(),
    newStart.getMinutes(),
    newStart.getSeconds(),
    0
  );
  const adjustedEnd = new Date(adjustedStart.getTime() + durationMs);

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
        location: location || undefined,
        start: { dateTime: adjustedStart.toISOString() },
        end: { dateTime: adjustedEnd.toISOString() },
        extendedProperties: extendedPropertiesFor(customColor),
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
}) {
  const { accessToken, seriesId, originalStart, summary, start, end, location, customColor } =
    params;

  const master = await fetchEvent(accessToken, seriesId);
  const recurrence: string[] = Array.isArray(master.recurrence) ? master.recurrence : [];
  const rruleLine = recurrence.find((r: string) => r.startsWith('RRULE:'));
  if (!rruleLine) {
    return NextResponse.json({ error: 'Series has no recurrence rule' }, { status: 400 });
  }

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

  const newRecurrence = [stripRRuleEnd(rruleLine)];

  const createRes = await fetch(
    'https://www.googleapis.com/calendar/v3/calendars/primary/events',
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
          dateTime: new Date(start).toISOString(),
          timeZone: master.start?.timeZone || undefined,
        },
        end: {
          dateTime: new Date(end).toISOString(),
          timeZone: master.end?.timeZone || undefined,
        },
        recurrence: newRecurrence,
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
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        summary,
        location: location || undefined,
        start: { dateTime: new Date(start).toISOString() },
        end: { dateTime: new Date(end).toISOString() },
        extendedProperties: extendedPropertiesFor(customColor),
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
