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

async function deleteFollowingInSeries(accessToken: string, seriesId: string, originalStart: string) {
  const masterRes = await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events/${seriesId}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!masterRes.ok) {
    const errText = await masterRes.text();
    return NextResponse.json(
      { error: 'Failed to load recurring series', detail: errText },
      { status: 500 }
    );
  }
  const master = await masterRes.json();
  const recurrence: string[] = Array.isArray(master.recurrence) ? master.recurrence : [];
  const rruleLine = recurrence.find((r: string) => r.startsWith('RRULE:'));
  if (!rruleLine) {
    return NextResponse.json({ error: 'Series has no recurrence rule' }, { status: 400 });
  }

  // End the series the instant before this occurrence, deleting it and everything after.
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
      { error: 'Failed to truncate series', detail: errText },
      { status: 500 }
    );
  }

  return NextResponse.json({ status: 'success' });
}

export async function DELETE(req: Request) {
  const tokenPath = path.join(process.cwd(), '.tokens.json');

  if (!fs.existsSync(tokenPath)) {
    return NextResponse.json(
      { error: 'No tokens found. Visit /api/google/login first.' },
      { status: 401 }
    );
  }

  const url = new URL(req.url);
  const id = url.searchParams.get('id');
  const scope = url.searchParams.get('scope');
  const seriesId = url.searchParams.get('seriesId');
  const originalStart = url.searchParams.get('originalStart');

  if (!id) {
    return NextResponse.json({ error: 'Missing event id' }, { status: 400 });
  }

  const accessToken = await getFreshAccessToken();

  if (scope === 'all' && seriesId) {
    const calRes = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events/${seriesId}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    if (!calRes.ok && calRes.status !== 410) {
      const errText = await calRes.text();
      return NextResponse.json(
        { error: 'Failed to delete series', detail: errText },
        { status: 500 }
      );
    }
    return NextResponse.json({ status: 'success' });
  }

  if (scope === 'following' && seriesId && originalStart) {
    return deleteFollowingInSeries(accessToken, seriesId, originalStart);
  }

  const calRes = await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events/${id}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  if (!calRes.ok && calRes.status !== 410) {
    const errText = await calRes.text();
    return NextResponse.json(
      { error: 'Failed to delete event', detail: errText },
      { status: 500 }
    );
  }

  return NextResponse.json({ status: 'success' });
}
