import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';

const MY_EMAIL = 'wally.hamidzadah.2027@marshall.usc.edu';

export async function GET() {
  const tokenPath = path.join(process.cwd(), '.tokens.json');

  if (!fs.existsSync(tokenPath)) {
    return NextResponse.json(
      { error: 'No tokens found. Visit /api/google/login first.' },
      { status: 401 }
    );
  }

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

  const past = new Date();
  past.setDate(past.getDate() - 30);
  const future = new Date();
  future.setDate(future.getDate() + 90);

  const items: any[] = [];
  let pageToken: string | undefined;

  do {
    const params = new URLSearchParams({
      timeMin: past.toISOString(),
      timeMax: future.toISOString(),
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: '250',
    });
    if (pageToken) params.set('pageToken', pageToken);

    const calRes = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events?${params.toString()}`,
      {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
      }
    );

    if (!calRes.ok) {
      const errText = await calRes.text();
      return NextResponse.json(
        { error: 'Failed to fetch Google Calendar events', detail: errText },
        { status: 500 }
      );
    }

    const data = await calRes.json();
    items.push(...(data.items || []));
    pageToken = data.nextPageToken;
  } while (pageToken);

  const events = items.map((e: any) => {
    const attendees = Array.isArray(e.attendees)
      ? e.attendees
          .map((a: any) => (a?.email ? String(a.email).trim().toLowerCase() : null))
          .filter((email: string | null): email is string => Boolean(email))
      : [];

    const hasOtherAttendees = attendees.some(
      (email: string) => email.toLowerCase() !== MY_EMAIL.toLowerCase()
    );

    return {
      id: e.id,
      summary: e.summary || '(No title)',
      start: e.start?.dateTime || e.start?.date,
      end: e.end?.dateTime || e.end?.date,
      location: e.location || null,
      description: e.description || null,
      attendees,
      hasOtherAttendees,
      hangoutLink: e.hangoutLink || null,
      recurringEventId: e.recurringEventId || null,
      customColor:
        typeof e?.extendedProperties?.private?.customColor === 'string'
          ? e.extendedProperties.private.customColor
          : null,
    };
  });

  return NextResponse.json({ status: 'success', count: events.length, events });
}
