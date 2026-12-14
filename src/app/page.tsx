'use client';

import { useEffect, useRef, useState } from 'react';
import { Calendar, dateFnsLocalizer, SlotInfo, Views, type View } from 'react-big-calendar';
import withDragAndDrop, {
  type EventInteractionArgs,
} from 'react-big-calendar/lib/addons/dragAndDrop';
import { format, parse, startOfWeek, getDay, addDays, differenceInCalendarDays } from 'date-fns';
import { RRule } from 'rrule';
import 'react-big-calendar/lib/css/react-big-calendar.css';
import 'react-big-calendar/lib/addons/dragAndDrop/styles.css';
import './calendar-overrides.css';

const locales = {};
const localizer = dateFnsLocalizer({
  format,
  parse,
  startOfWeek,
  getDay,
  locales,
});
const DragAndDropCalendar = withDragAndDrop<CalendarEvent, object>(Calendar);

const OUTLOOK_COLOR = '#d83b01';
const GOOGLE_COLOR = '#1a73e8';
const EVENT_PURPLE = '#8b5cf6';
const EVENT_GOOGLE_BLUE = '#4f78b8';
const EVENT_OUTLOOK_GREEN = '#0e7c3f';
const COLOR_SWATCHES = [
  '#8b5cf6',
  '#1a73e8',
  '#0e7c3f',
  '#dc2626',
  '#f97316',
  '#eab308',
  '#ec4899',
  '#06b6d4',
  '#6b7280',
] as const;
const RECURRENCE_OPTIONS = [
  { value: 'none', label: 'Does not repeat' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekdays', label: 'Every weekday (Mon–Fri)' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'yearly', label: 'Yearly' },
  { value: 'custom', label: 'Custom...' },
] as const;
const RRULE_BY_RECURRENCE: Record<string, string> = {
  daily: 'RRULE:FREQ=DAILY',
  weekdays: 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
  weekly: 'RRULE:FREQ=WEEKLY',
  monthly: 'RRULE:FREQ=MONTHLY',
  yearly: 'RRULE:FREQ=YEARLY',
};
const CUSTOM_RECURRENCE_UNITS = [
  { value: 'day', label: 'day' },
  { value: 'week', label: 'week' },
  { value: 'month', label: 'month' },
  { value: 'year', label: 'year' },
] as const;
const WEEKDAY_OPTIONS = [
  { code: 'SU', label: 'S' },
  { code: 'MO', label: 'M' },
  { code: 'TU', label: 'T' },
  { code: 'WE', label: 'W' },
  { code: 'TH', label: 'T' },
  { code: 'FR', label: 'F' },
  { code: 'SA', label: 'S' },
] as const;
const MY_EMAIL = 'wally.hamidzadah.2027@marshall.usc.edu';
const SYNC_INTERVAL_MS = 10 * 60 * 1000;
const NOTIFY_MINUTES_BEFORE = 10;
const NOTIFICATIONS_PREF_KEY = 'calendar-sync:notifications-enabled';

type ChimeNote = {
  freq: number;
  offset: number;
  duration: number;
  type: OscillatorType;
  gain: number;
  overtoneGain?: number;
};

// 3 ascending notes, each ringing out slowly. Last note starts at 0.4s and
// rings for 1.7s, so the chime runs ~2.1s total.
const CHIME_NOTES: ChimeNote[] = [659.25, 880, 1108.73].map((freq, i) => ({
  freq,
  offset: i * 0.2,
  duration: 1.7,
  type: 'sine',
  gain: 0.22,
  overtoneGain: 0.05,
}));

type CalendarEvent = {
  id?: string;
  title: string;
  start: Date;
  end: Date;
  location: string | null;
  description?: string | null;
  attendees?: string[] | null;
  hasOtherAttendees?: boolean;
  customColor?: string | null;
  hangoutLink?: string | null;
  recurringEventId?: string | null;
  source: 'Outlook' | 'Google';
  // Shown on screen but not yet confirmed by a reload from Google, so it can't be changed yet.
  pending?: boolean;
};

// Start times a new recurring event will have, so the whole series shows before Google
// answers. Works on wall-clock time (stored as UTC) so a 2pm event stays at 2pm across DST.
function previewOccurrences(start: Date, rule: string): Date[] {
  const floating = (d: Date) =>
    new Date(
      Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()),
    );
  const horizon = addDays(new Date(), 90); // same window /api/google/events returns

  try {
    const options = RRule.parseString(rule.replace(/^RRULE:/, ''));
    const occurrences = new RRule({ ...options, dtstart: floating(start) })
      .between(floating(start), floating(horizon), true)
      .map(
        (d) =>
          new Date(
            d.getUTCFullYear(),
            d.getUTCMonth(),
            d.getUTCDate(),
            d.getUTCHours(),
            d.getUTCMinutes(),
          ),
      );
    return occurrences.length > 0 ? occurrences : [start];
  } catch {
    return [start];
  }
}

function hasMeetingLink(event: CalendarEvent): string | null {
  if (event.hangoutLink) return event.hangoutLink;

  const text = `${event.location ?? ''}\n${event.description ?? ''}`.trim();
  if (!text) return null;

  const urlMatches = text.match(/https:\/\/[^\s)>'"]+/gi) || [];
  for (const rawUrl of urlMatches) {
    const url = rawUrl.replace(/[),.;]+$/g, '').trim();

    try {
      const parsed = new URL(url);
      const host = parsed.hostname.toLowerCase();

      if (
        host === 'zoom.us' ||
        host.endsWith('.zoom.us') ||
        host === 'teams.microsoft.com' ||
        host.endsWith('.teams.microsoft.com') ||
        host === 'meet.google.com' ||
        host.endsWith('.meet.google.com')
      ) {
        return url;
      }
    } catch {
      // Ignore malformed URLs and continue scanning.
    }

    if (url.toLowerCase().startsWith('https://')) {
      return url;
    }
  }

  return null;
}

function hasOtherAttendees(event: CalendarEvent) {
  if (typeof event.hasOtherAttendees === 'boolean') {
    return event.hasOtherAttendees;
  }

  const attendees = event.attendees ?? [];
  const me = MY_EMAIL.toLowerCase();
  return attendees.some((email) => {
    const normalized = (email || '').trim().toLowerCase();
    return normalized.length > 0 && normalized !== me;
  });
}

function toLocalInputValue(date: Date) {
  const offset = date.getTimezoneOffset();
  const local = new Date(date.getTime() - offset * 60000);
  return local.toISOString().slice(0, 16);
}

function formatRelativeSync(isoTimestamp: string | null, now: Date) {
  if (!isoTimestamp) return 'syncing...';

  const diffMs = now.getTime() - new Date(isoTimestamp).getTime();
  if (diffMs < 0) return 'just now';

  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr${hours === 1 ? '' : 's'} ago`;

  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

export default function Home() {
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [editing, setEditing] = useState(false);
  const [formData, setFormData] = useState({
    summary: '',
    start: '',
    end: '',
    location: '',
  });
  const [formCustomColor, setFormCustomColor] = useState<string | null>(null);
  const [formRecurrence, setFormRecurrence] = useState<
    'none' | 'daily' | 'weekly' | 'weekdays' | 'monthly' | 'yearly' | 'custom'
  >('none');
  const [customInterval, setCustomInterval] = useState(1);
  const [customUnit, setCustomUnit] = useState<'day' | 'week' | 'month' | 'year'>('week');
  const [customByDay, setCustomByDay] = useState<string[]>([]);
  const [customEndType, setCustomEndType] = useState<'never' | 'date' | 'count'>('never');
  const [customEndDate, setCustomEndDate] = useState('');
  const [customEndCount, setCustomEndCount] = useState(13);
  const [recurrenceAction, setRecurrenceAction] = useState<
    { type: 'edit' | 'delete'; event: CalendarEvent } | null
  >(null);
  const [editScope, setEditScope] = useState<'single' | 'following' | 'all'>('single');
  const [editSeriesId, setEditSeriesId] = useState<string | null>(null);
  const [editOriginalStart, setEditOriginalStart] = useState<Date | null>(null);
  const [creating, setCreating] = useState(false);
  // Separate from `error` so that a successful background sync doesn't wipe it.
  const [saveError, setSaveError] = useState<string | null>(null);
  const pendingWritesRef = useRef(0);
  const writeVersionRef = useRef(0);
  const [showOutlook, setShowOutlook] = useState(true);
  const [showGoogle, setShowGoogle] = useState(true);
  const [outlookCount, setOutlookCount] = useState(0);
  const [googleCount, setGoogleCount] = useState(0);
  const [outlookSyncedAt, setOutlookSyncedAt] = useState<string | null>(null);
  const [tzWarnings, setTzWarnings] = useState<string[]>([]);
  const [relativeNow, setRelativeNow] = useState(new Date());
  const [view, setView] = useState<View>(Views.WORK_WEEK);
  const [date, setDate] = useState(new Date());
  const [modalClosing, setModalClosing] = useState(false);
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const notifiedKeysRef = useRef<Set<string>>(new Set());
  const audioContextRef = useRef<AudioContext | null>(null);

  function getAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContextClass) return null;

    if (!audioContextRef.current) {
      audioContextRef.current = new AudioContextClass();
    }
    const ctx = audioContextRef.current;
    if (ctx.state === 'suspended') {
      ctx.resume();
    }
    return ctx;
  }

  function playChime() {
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;

    CHIME_NOTES.forEach(({ freq, offset, duration, type, gain: peakGain, overtoneGain }) => {
      const start = now + offset;

      const partials = [{ multiplier: 1, gain: peakGain }];
      if (overtoneGain) partials.push({ multiplier: 2, gain: overtoneGain });

      partials.forEach(({ multiplier, gain: partialGain }) => {
        const oscillator = ctx.createOscillator();
        const gain = ctx.createGain();
        oscillator.type = type;
        oscillator.frequency.value = freq * multiplier;
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(partialGain, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
        oscillator.connect(gain);
        gain.connect(ctx.destination);
        oscillator.start(start);
        oscillator.stop(start + duration);
      });
    });
  }

  function loadEvents(options?: { background?: boolean }) {
    const isBackgroundSync = options?.background === true;
    if (!isBackgroundSync) {
      setLoading(true);
    }

    // Each source fails independently: a network error or non-JSON response becomes an
    // `{ error }` object (no `status`), so the existing error branch below reports it and the
    // other source still renders instead of the whole load hanging or rejecting.
    const fetchSource = (url: string, label: string) =>
      fetch(url)
        .then((res) => res.json())
        .catch((err: unknown) => ({
          error: `${label}: ${err instanceof Error ? err.message : 'request failed'}`,
        }));

    const versionAtStart = writeVersionRef.current;
    const hadPendingWrites = pendingWritesRef.current > 0;

    Promise.all([
      fetchSource('/api/outlook', 'Outlook'),
      fetchSource('/api/google/events', 'Google'),
    ])
      .then(([outlookData, googleData]) => {
        const outlookEvents =
          outlookData.status === 'success'
            ? outlookData.cleanedEvents
                .map((e: any) => {
                  const start = e.start ? new Date(e.start) : null;
                  const end = e.end ? new Date(e.end) : null;
                  
                  // Skip events with invalid dates
                  if (!start || !end || isNaN(start.getTime()) || isNaN(end.getTime())) {
                    return null;
                  }
                  
                  return {
                    title: e.summary,
                    start,
                    end,
                    location: e.location,
                    description: e.description ?? null,
                    attendees: Array.isArray(e.attendees) ? e.attendees : null,
                    hasOtherAttendees:
                      typeof e.hasOtherAttendees === 'boolean' ? e.hasOtherAttendees : undefined,
                    customColor: typeof e.customColor === 'string' ? e.customColor : null,
                    source: 'Outlook' as const,
                  };
                })
                .filter((e: CalendarEvent | null): e is CalendarEvent => e !== null)
            : [];

        const googleEvents =
          googleData.status === 'success'
            ? googleData.events
                .map((e: any) => {
                  const start = e.start ? new Date(e.start) : null;
                  const end = e.end ? new Date(e.end) : null;
                  
                  // Skip events with invalid dates
                  if (!start || !end || isNaN(start.getTime()) || isNaN(end.getTime())) {
                    return null;
                  }
                  
                  return {
                    id: e.id,
                    title: e.summary,
                    start,
                    end,
                    location: e.location,
                    description: e.description ?? null,
                    attendees: Array.isArray(e.attendees) ? e.attendees : null,
                    hasOtherAttendees:
                      typeof e.hasOtherAttendees === 'boolean' ? e.hasOtherAttendees : undefined,
                    customColor: typeof e.customColor === 'string' ? e.customColor : null,
                    hangoutLink: typeof e.hangoutLink === 'string' ? e.hangoutLink : null,
                    recurringEventId:
                      typeof e.recurringEventId === 'string' ? e.recurringEventId : null,
                    source: 'Google' as const,
                  };
                })
                .filter((e: CalendarEvent | null): e is CalendarEvent => e !== null)
            : [];

        if (outlookData.status !== 'success') setError((p) => p || outlookData.error);
        if (googleData.status !== 'success') setError((p) => p || googleData.error);
        if (outlookData.status === 'success' && googleData.status === 'success') {
          setError(null);
        }

        setOutlookCount(outlookEvents.length);
        setGoogleCount(googleEvents.length);
        setOutlookSyncedAt(typeof outlookData?.syncedAt === 'string' ? outlookData.syncedAt : null);
        setTzWarnings(
          Array.isArray(outlookData?.warnings)
            ? outlookData.warnings.filter((w: unknown): w is string => typeof w === 'string')
            : [],
        );
        const googleIsStale =
          hadPendingWrites || writeVersionRef.current !== versionAtStart;
        setEvents((prev) => [
          ...outlookEvents,
          ...(googleIsStale || googleData.status !== 'success'
            ? prev.filter((e) => e.source === 'Google')
            : googleEvents),
        ]);
        if (!isBackgroundSync) {
          setLoading(false);
        }
      })
      .catch((err) => {
        setError(err.message);
        if (!isBackgroundSync) {
          setLoading(false);
        }
      });
  }

  useEffect(() => {
    loadEvents();
  }, []);

  useEffect(() => {
    const interval = window.setInterval(() => {
      loadEvents({ background: true });
    }, SYNC_INTERVAL_MS);

    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    const interval = window.setInterval(() => setRelativeNow(new Date()), 30000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    const wantsNotifications = window.localStorage.getItem(NOTIFICATIONS_PREF_KEY) === 'true';
    if (wantsNotifications && Notification.permission === 'granted') {
      setNotificationsEnabled(true);
    }
  }, []);

  function toggleNotifications() {
    if (typeof window === 'undefined' || !('Notification' in window)) return;

    if (notificationsEnabled) {
      setNotificationsEnabled(false);
      window.localStorage.setItem(NOTIFICATIONS_PREF_KEY, 'false');
      return;
    }

    // Create the AudioContext during this click (a user gesture) so browser
    // autoplay policy allows it to play later from a timer-driven notification.
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    if (AudioContextClass && !audioContextRef.current) {
      audioContextRef.current = new AudioContextClass();
    }

    Notification.requestPermission().then((permission) => {
      if (permission === 'granted') {
        setNotificationsEnabled(true);
        window.localStorage.setItem(NOTIFICATIONS_PREF_KEY, 'true');
      }
    });
  }

  useEffect(() => {
    if (!notificationsEnabled || typeof window === 'undefined' || !('Notification' in window)) {
      return;
    }
    if (Notification.permission !== 'granted') return;

    const now = relativeNow.getTime();
    for (const event of events) {
      const minutesUntilStart = (event.start.getTime() - now) / 60000;
      if (minutesUntilStart < 0 || minutesUntilStart > NOTIFY_MINUTES_BEFORE) continue;

      const key = `${event.source}|${event.title}|${event.start.toISOString()}`;
      if (notifiedKeysRef.current.has(key)) continue;
      notifiedKeysRef.current.add(key);

      const notification = new Notification(event.title, {
        body: `${format(event.start, 'h:mm a')}${event.location ? ' · ' + event.location : ''}`,
        tag: key,
      });
      notification.onclick = () => {
        window.focus();
        notification.close();
      };
      playChime();
    }
  }, [events, relativeNow, notificationsEnabled]);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') {
        return;
      }

      const key = e.key.toLowerCase();
      if (key === 'm') {
        setView(Views.MONTH);
      } else if (key === 'w') {
        setView(Views.WORK_WEEK);
      } else if (key === 'd') {
        setView(Views.DAY);
      } else if (key === 't') {
        setDate(new Date());
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Delete/Backspace removes the event whose details are open. Re-subscribes on every
  // render so the handler always sees the current events. A Mac's "delete" key is Backspace.
  useEffect(() => {
    function handleDeleteKey(e: KeyboardEvent) {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (!selectedEvent || editing || creating || recurrenceAction || modalClosing) return;
      if (selectedEvent.source !== 'Google' || selectedEvent.pending) return;
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;

      e.preventDefault();
      startDelete(selectedEvent); // recurring events still ask which ones to delete
    }

    window.addEventListener('keydown', handleDeleteKey);
    return () => window.removeEventListener('keydown', handleDeleteKey);
  });

  // Enter/Return saves while the new-event or edit form is open.
  useEffect(() => {
    function handleEnterKey(e: KeyboardEvent) {
      if (e.key !== 'Enter' || e.repeat || e.isComposing) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (!(creating || editing) || recurrenceAction || modalClosing) return;
      // Leave Enter alone on buttons and dropdowns, so it still presses Cancel or opens a list.
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'BUTTON' || activeTag === 'SELECT') return;

      e.preventDefault();
      handleSave();
    }

    window.addEventListener('keydown', handleEnterKey);
    return () => window.removeEventListener('keydown', handleEnterKey);
  });

  if (loading) return <main style={{ padding: 40 }}>Loading events...</main>;

  const filteredEvents = events.filter((e) => {
    if (e.source === 'Outlook' && !showOutlook) return false;
    if (e.source === 'Google' && !showGoogle) return false;
    if (e.title.trim().toLowerCase() === 'home') return false;
    if (searchTerm) {
      const t = searchTerm.toLowerCase();
      return (
        e.title.toLowerCase().includes(t) ||
        (e.location && e.location.toLowerCase().includes(t))
      );
    }
    return true;
  });

  function openEditForm(event: CalendarEvent) {
    setFormData({
      summary: event.title,
      start: toLocalInputValue(event.start),
      end: toLocalInputValue(event.end),
      location: event.location || '',
    });
    setFormCustomColor(event.customColor || null);
    setEditing(true);
  }

  function startEdit(event: CalendarEvent) {
    if (event.recurringEventId) {
      setRecurrenceAction({ type: 'edit', event });
      return;
    }
    setEditScope('single');
    setEditSeriesId(null);
    setEditOriginalStart(null);
    openEditForm(event);
  }

  function startDelete(event: CalendarEvent) {
    if (event.recurringEventId) {
      setRecurrenceAction({ type: 'delete', event });
      return;
    }
    handleDelete(event);
  }

  function chooseScope(scope: 'single' | 'following' | 'all') {
    if (!recurrenceAction) return;
    const { type, event } = recurrenceAction;
    setEditScope(scope);
    setEditSeriesId(event.recurringEventId || null);
    setEditOriginalStart(event.start);
    setRecurrenceAction(null);
    if (type === 'edit') {
      openEditForm(event);
    } else {
      handleDelete(event, scope, event.recurringEventId || null, event.start);
    }
  }

  function openCreateForm(slotStart?: Date, slotEnd?: Date) {
    const start = slotStart || new Date();
    const end = slotEnd || new Date(start.getTime() + 30 * 60000);
    setFormData({
      summary: '',
      start: toLocalInputValue(start),
      end: toLocalInputValue(end),
      location: '',
    });
    setSelectedEvent(null);
    setFormCustomColor(null);
    setFormRecurrence('none');
    setCustomInterval(1);
    setCustomUnit('week');
    setCustomByDay([WEEKDAY_OPTIONS[start.getDay()].code]);
    setCustomEndType('never');
    setCustomEndDate('');
    setCustomEndCount(13);
    setEditScope('single');
    setEditSeriesId(null);
    setEditOriginalStart(null);
    setCreating(true);
  }

  function buildCustomRRule(): string {
    const freqByUnit: Record<typeof customUnit, string> = {
      day: 'DAILY',
      week: 'WEEKLY',
      month: 'MONTHLY',
      year: 'YEARLY',
    };
    const parts = [`FREQ=${freqByUnit[customUnit]}`];
    if (customInterval > 1) parts.push(`INTERVAL=${customInterval}`);
    if (customUnit === 'week' && customByDay.length > 0) {
      parts.push(`BYDAY=${customByDay.join(',')}`);
    }
    if (customEndType === 'date' && customEndDate) {
      parts.push(`UNTIL=${customEndDate.replace(/-/g, '')}T235959Z`);
    } else if (customEndType === 'count' && customEndCount > 0) {
      parts.push(`COUNT=${customEndCount}`);
    }
    return `RRULE:${parts.join(';')}`;
  }

  function toggleCustomByDay(code: string) {
    setCustomByDay((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]
    );
  }

  // Shows a change immediately, sends it to Google in the background, and undoes it if
  // Google rejects it. Once nothing is in flight, a silent sync picks up Google's version.
  async function applyChange(
    removed: CalendarEvent[],
    added: CalendarEvent[],
    request: () => Promise<Response>,
    failureMessage: string,
  ) {
    pendingWritesRef.current += 1;
    writeVersionRef.current += 1;
    setSaveError(null);
    setEvents((prev) => [...prev.filter((e) => !removed.includes(e)), ...added]);

    try {
      const res = await request();
      const data = await res.json();
      if (data.status !== 'success') throw new Error(data.error || failureMessage);

      // A new single event gets its real id right away, so it can be edited at once.
      if (removed.length === 0 && added.length === 1 && data.event?.id) {
        setEvents((prev) =>
          prev.map((e) =>
            e === added[0] ? { ...e, id: data.event.id, pending: false } : e,
          ),
        );
      }
    } catch (err: any) {
      setEvents((prev) => [...prev.filter((e) => !added.includes(e)), ...removed]);
      setSaveError(`${failureMessage}: ${err.message}`);
    } finally {
      pendingWritesRef.current -= 1;
      writeVersionRef.current += 1;
      if (pendingWritesRef.current === 0) {
        loadEvents({ background: true });
      }
    }
  }

  // The loaded events a change applies to, given the recurrence scope.
  function eventsInScope(
    event: CalendarEvent,
    scope: 'single' | 'following' | 'all',
    seriesId?: string | null,
    originalStart?: Date | null,
  ) {
    return events.filter((e) => {
      if (e.source !== 'Google') return false;
      if (scope === 'single' || !seriesId) return e.id === event.id;
      if (e.recurringEventId !== seriesId) return false;
      return scope === 'all' || !originalStart || e.start >= originalStart;
    });
  }

  function handleSave() {
    const start = new Date(formData.start);
    const end = new Date(formData.end);
    if (!formData.summary || isNaN(start.getTime()) || isNaN(end.getTime()) || end < start) {
      setSaveError('Add a title, and an end time after the start time.');
      return;
    }

    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const changes = {
      title: formData.summary,
      location: formData.location || null,
      customColor: formCustomColor,
    };

    if (creating) {
      const recurrenceRule =
        formRecurrence === 'custom'
          ? buildCustomRRule()
          : RRULE_BY_RECURRENCE[formRecurrence] || undefined;
      const duration = end.getTime() - start.getTime();
      const starts = recurrenceRule ? previewOccurrences(start, recurrenceRule) : [start];
      const added = starts.map((s) => ({
        ...changes,
        start: s,
        end: new Date(s.getTime() + duration),
        source: 'Google' as const,
        pending: true,
      }));
      const body = JSON.stringify({
        ...formData,
        customColor: formCustomColor || undefined,
        recurrenceRule,
        timeZone,
      });
      void applyChange(
        [],
        added,
        () =>
          fetch('/api/google/create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body,
          }),
        `Couldn't create "${formData.summary}"`,
      );
    } else if (editing && selectedEvent?.id) {
      const duration = end.getTime() - start.getTime();
      const removed = eventsInScope(selectedEvent, editScope, editSeriesId, editOriginalStart);
      const dayShift =
        editScope === 'following' && editOriginalStart
          ? differenceInCalendarDays(start, editOriginalStart)
          : 0;
      const added = removed.map((e) => {
        let nextStart = start;
        if (editScope !== 'single') {
          // Series edits keep each occurrence's date and take the new time of day.
          nextStart = addDays(e.start, dayShift);
          nextStart.setHours(start.getHours(), start.getMinutes(), 0, 0);
        }
        return {
          ...e,
          ...changes,
          start: nextStart,
          end: new Date(nextStart.getTime() + duration),
          pending: editScope !== 'single',
        };
      });
      const body = JSON.stringify({
        id: selectedEvent.id,
        ...formData,
        customColor: formCustomColor || undefined,
        timeZone,
        scope: editScope !== 'single' ? editScope : undefined,
        seriesId: editScope !== 'single' ? editSeriesId || undefined : undefined,
        originalStart:
          editScope === 'following' && editOriginalStart
            ? editOriginalStart.toISOString()
            : undefined,
      });
      void applyChange(
        removed,
        added,
        () =>
          fetch('/api/google/update', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body,
          }),
        `Couldn't save "${formData.summary}"`,
      );
    }

    setCreating(false);
    setEditing(false);
    setSelectedEvent(null);
    setEditScope('single');
    setEditSeriesId(null);
    setEditOriginalStart(null);
  }

  function handleDelete(
    target?: CalendarEvent,
    scope: 'single' | 'following' | 'all' = 'single',
    seriesId?: string | null,
    originalStart?: Date | null
  ) {
    const event = target || selectedEvent;
    if (!event?.id) return;

    const params = new URLSearchParams({ id: event.id });
    if (scope !== 'single' && seriesId) {
      params.set('scope', scope);
      params.set('seriesId', seriesId);
      if (scope === 'following' && originalStart) {
        params.set('originalStart', originalStart.toISOString());
      }
    }
    void applyChange(
      eventsInScope(event, scope, seriesId, originalStart),
      [],
      () => fetch(`/api/google/delete?${params.toString()}`, { method: 'DELETE' }),
      `Couldn't delete "${event.title}"`,
    );
    setSelectedEvent(null);
  }

  function handleEventTimeChange({
    event,
    start,
    end,
  }: EventInteractionArgs<CalendarEvent>) {
    if (event.source !== 'Google' || !event.id || event.pending) {
      return;
    }

    const moved = { ...event, start: new Date(start), end: new Date(end) };
    void applyChange(
      [event],
      [moved],
      () =>
        fetch('/api/google/update', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: event.id,
            summary: event.title,
            start: moved.start,
            end: moved.end,
            location: event.location || '',
            customColor: event.customColor || undefined,
          }),
        }),
      `Couldn't reschedule "${event.title}"`,
    );
  }

  function handleEventDrop(args: EventInteractionArgs<CalendarEvent>) {
    handleEventTimeChange(args);
  }

  function handleEventResize(args: EventInteractionArgs<CalendarEvent>) {
    handleEventTimeChange(args);
  }

  function closeModal() {
    setModalClosing(true);
    window.setTimeout(() => {
      setSelectedEvent(null);
      setEditing(false);
      setCreating(false);
      setRecurrenceAction(null);
      setEditScope('single');
      setEditSeriesId(null);
      setEditOriginalStart(null);
      setModalClosing(false);
    }, 180);
  }

  const inputStyle: React.CSSProperties = {
    width: '100%',
    height: 38,
    padding: '0 12px',
    background: '#141b28',
    border: '1px solid #2f3a4d',
    borderRadius: 10,
    color: '#e5e5e5',
    fontSize: 13,
    fontWeight: 500,
    marginBottom: 12,
    transition: 'all 180ms ease',
  };

  const labelStyle: React.CSSProperties = {
    fontSize: 11,
    color: '#93a0b5',
    marginBottom: 6,
    fontWeight: 650,
    letterSpacing: '0.03em',
    textTransform: 'uppercase',
    display: 'block',
  };

  const buttonPrimary: React.CSSProperties = {
    height: 36,
    padding: '0 16px',
    background: '#2d3f5b',
    border: '1px solid #4c6389',
    color: '#fff',
    borderRadius: 10,
    cursor: 'pointer',
    fontSize: 13,
    fontWeight: 600,
    letterSpacing: '0.01em',
    marginRight: 8,
    transition: 'all 180ms ease',
    boxShadow: '0 6px 16px rgba(0,0,0,0.24)',
  };

  const buttonSecondary: React.CSSProperties = {
    height: 36,
    padding: '0 16px',
    background: '#1d2634',
    border: '1px solid #344055',
    color: '#e5e5e5',
    borderRadius: 10,
    cursor: 'pointer',
    fontSize: 13,
    fontWeight: 600,
    marginRight: 8,
    transition: 'all 180ms ease',
  };

  const buttonDanger: React.CSSProperties = {
    height: 36,
    padding: '0 16px',
    background: '#3c2325',
    border: '1px solid #6a383b',
    color: '#ff8a8a',
    borderRadius: 10,
    cursor: 'pointer',
    fontSize: 13,
    fontWeight: 600,
    transition: 'all 180ms ease',
  };

  const toggleChip = (active: boolean, color: string): React.CSSProperties => ({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 36,
    padding: '0 12px',
    borderRadius: 10,
    border: `1px solid ${active ? color : '#333'}`,
    background: active ? `${color}22` : '#1a1a1a',
    color: active ? '#fff' : '#777',
    cursor: 'pointer',
    fontSize: 13,
    fontWeight: 560,
    transition: 'all 180ms ease',
  });

  const selectedEventMeetingLink = selectedEvent ? hasMeetingLink(selectedEvent) : null;
  const isDnDView = view === Views.WORK_WEEK || view === Views.DAY;

  return (
    <main
      style={{
        width: '100%',
        maxWidth: 2000,
        margin: '0 auto',
        padding: 'clamp(20px, 2vw, 30px)',
        boxSizing: 'border-box',
        fontFamily: 'var(--font-inter), "Segoe UI", sans-serif',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 16,
          flexWrap: 'wrap',
          gap: 12,
          background: '#1a2230',
          border: '1px solid #2a3342',
          borderBottom: '1px solid #3a4a63',
          borderRadius: 10,
          padding: '14px 14px 12px',
          boxShadow: '0 10px 30px rgba(0,0,0,0.24)',
        }}
      >
        <h1 style={{ fontSize: 30, fontWeight: 720, letterSpacing: '-0.02em', margin: 0 }}>Calendar</h1>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              style={toggleChip(showOutlook, OUTLOOK_COLOR)}
              onClick={() => setShowOutlook((v) => !v)}
            >
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  background: OUTLOOK_COLOR,
                  display: 'inline-block',
                }}
              />
              Outlook ({outlookCount})
            </button>
            <button
              style={toggleChip(showGoogle, GOOGLE_COLOR)}
              onClick={() => setShowGoogle((v) => !v)}
            >
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  background: GOOGLE_COLOR,
                  display: 'inline-block',
                }}
              />
              Google ({googleCount})
            </button>
            <button
              type="button"
              style={toggleChip(notificationsEnabled, '#eab308')}
              onClick={toggleNotifications}
              title={
                notificationsEnabled
                  ? `Notifications on (${NOTIFY_MINUTES_BEFORE} min before events)`
                  : 'Turn on event notifications'
              }
            >
              {notificationsEnabled ? '🔔' : '🔕'} Notifications
            </button>
            <button
              type="button"
              onClick={() => loadEvents()}
              title="Refresh Outlook feed"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 36,
                height: 36,
                borderRadius: 10,
                border: '1px solid #344055',
                background: '#1d2634',
                color: '#c9d3e5',
                cursor: 'pointer',
                fontSize: 13,
                transition: 'all 180ms ease',
              }}
            >
              ↻
            </button>
            <span style={{ fontSize: 12, color: '#93a0b5', fontWeight: 500 }}>
              synced {formatRelativeSync(outlookSyncedAt, relativeNow)}
            </span>
          </div>
          <input
            type="text"
            placeholder="Search events..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            style={{
              height: 36,
              padding: '0 12px',
              background: '#141b28',
              border: '1px solid #2f3a4d',
              borderRadius: 10,
              color: '#e5e5e5',
              width: 220,
              fontSize: 13,
              transition: 'all 180ms ease',
            }}
          />
          <button style={buttonPrimary} onClick={() => openCreateForm()}>
            + New Event
          </button>
        </div>
      </div>

      {error && (
        <div style={{ color: '#c00', marginBottom: 12 }}>
          Warning: {error}{' '}
          <button
            onClick={() => setError(null)}
            style={{ background: 'none', border: 'none', color: '#c00', cursor: 'pointer' }}
          >
            dismiss
          </button>
        </div>
      )}

      {saveError && !creating && !editing && (
        <div style={{ color: '#c00', marginBottom: 12 }}>
          Warning: {saveError}{' '}
          <button
            onClick={() => setSaveError(null)}
            style={{ background: 'none', border: 'none', color: '#c00', cursor: 'pointer' }}
          >
            dismiss
          </button>
        </div>
      )}

      {tzWarnings.length > 0 && (
        <div
          style={{
            color: '#8a5a00',
            background: '#fff4d6',
            border: '1px solid #e5c675',
            borderRadius: 8,
            padding: '8px 12px',
            marginBottom: 12,
            fontSize: 13,
          }}
        >
          {tzWarnings.map((w, i) => (
            <div key={i}>Warning: {w}</div>
          ))}
          <button
            onClick={() => setTzWarnings([])}
            style={{ background: 'none', border: 'none', color: '#8a5a00', cursor: 'pointer', padding: 0, marginTop: 4 }}
          >
            dismiss
          </button>
        </div>
      )}

      {searchTerm && (
        <div style={{ color: '#888', fontSize: 13, marginBottom: 8 }}>
          {filteredEvents.length} match{filteredEvents.length === 1 ? '' : 'es'} for &quot;{searchTerm}&quot;
        </div>
      )}

      <div style={{ height: '84vh' }}>
        <DragAndDropCalendar
          localizer={localizer}
              scrollToTime={new Date(1970, 0, 1, 6, 0, 0)}
          step={15}
          timeslots={4}
          events={filteredEvents}
          startAccessor="start"
          endAccessor="end"
          view={view}
          onView={setView}
          date={date}
          onNavigate={setDate}
          views={[Views.MONTH, Views.WORK_WEEK, Views.DAY, Views.AGENDA]}
          messages={{ work_week: 'Week' }}
          selectable
          resizable
          draggableAccessor={(event: CalendarEvent) =>
            isDnDView && event.source === 'Google' && !event.pending
          }
          resizableAccessor={(event: CalendarEvent) =>
            isDnDView && event.source === 'Google' && !event.pending
          }
          onEventDrop={handleEventDrop}
          onEventResize={handleEventResize}
          eventPropGetter={(event: CalendarEvent) => {
            const meetingLink = hasMeetingLink(event);
            const hasOthers = hasOtherAttendees(event);
            const accentColor = event.customColor
              ? event.customColor
              : meetingLink || hasOthers
                ? EVENT_PURPLE
                : event.source === 'Google'
                  ? EVENT_GOOGLE_BLUE
                  : EVENT_OUTLOOK_GREEN;

            return {
              style: {
                ['--event-accent' as string]: accentColor,
                cursor:
                  isDnDView && event.source === 'Outlook'
                    ? 'not-allowed'
                    : isDnDView && event.source === 'Google'
                      ? 'grab'
                      : undefined,
              },
            };
          }}
          onSelectEvent={(event: CalendarEvent) => setSelectedEvent(event)}
          onSelectSlot={(slot: SlotInfo) => {
            // react-big-calendar leaves a keydown listener behind after a mouse press and
            // replays that press on the next key, which opened the New Event form.
            if (window.event?.type.startsWith('key')) return;
            openCreateForm(slot.start, slot.end);
          }}
        />
      </div>

      {(selectedEvent || creating) && (
        <div
          onClick={closeModal}
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: modalClosing ? 'rgba(0,0,0,0)' : 'rgba(5,8,14,0.72)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            transition: 'background 180ms ease',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: '#1a2230',
              color: '#e8edf6',
              padding: 24,
              borderRadius: 10,
              maxWidth: 420,
              width: '90%',
              border: '1px solid #2f3a4d',
              boxShadow: '0 24px 60px rgba(0,0,0,0.42)',
              transform: modalClosing ? 'scale(0.98)' : 'scale(1)',
              opacity: modalClosing ? 0 : 1,
              transition: 'transform 180ms ease, opacity 180ms ease',
            }}
          >
            {recurrenceAction ? (
              <>
                <h2 style={{ fontSize: 16, marginBottom: 8 }}>
                  {recurrenceAction.type === 'edit' ? 'Edit recurring event' : 'Delete recurring event'}
                </h2>
                <div style={{ fontSize: 13, color: '#9aa4b2', marginBottom: 16 }}>
                  &ldquo;{recurrenceAction.event.title}&rdquo; is part of a recurring series. What
                  would you like to {recurrenceAction.type === 'edit' ? 'edit' : 'delete'}?
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 16 }}>
                  <button
                    style={{ ...buttonSecondary, width: '100%', marginRight: 0 }}
                    onClick={() => chooseScope('single')}
                  >
                    This event
                  </button>
                  <button
                    style={{ ...buttonSecondary, width: '100%', marginRight: 0 }}
                    onClick={() => chooseScope('following')}
                  >
                    This and following events
                  </button>
                  <button
                    style={{ ...buttonSecondary, width: '100%', marginRight: 0 }}
                    onClick={() => chooseScope('all')}
                  >
                    All events in the series
                  </button>
                </div>
                <button style={buttonSecondary} onClick={() => setRecurrenceAction(null)}>
                  Cancel
                </button>
              </>
            ) : creating || editing ? (
              <>
                <h2 style={{ fontSize: 16, marginBottom: editing && editScope !== 'single' ? 2 : 16 }}>
                  {creating ? 'New Google Event' : 'Edit Google Event'}
                </h2>
                {editing && editScope !== 'single' && (
                  <div style={{ fontSize: 12, color: '#9aa4b2', marginBottom: 14 }}>
                    Editing: {editScope === 'following' ? 'this and following events' : 'all events in the series'}
                  </div>
                )}
                <label style={labelStyle}>Title</label>
                <input
                  style={inputStyle}
                  autoFocus
                  value={formData.summary}
                  onChange={(e) => setFormData({ ...formData, summary: e.target.value })}
                />
                <label style={labelStyle}>Start</label>
                <input
                  type="datetime-local"
                  style={inputStyle}
                  value={formData.start}
                  onChange={(e) => setFormData({ ...formData, start: e.target.value })}
                />
                <label style={labelStyle}>End</label>
                <input
                  type="datetime-local"
                  style={inputStyle}
                  value={formData.end}
                  onChange={(e) => setFormData({ ...formData, end: e.target.value })}
                />
                <label style={labelStyle}>Location (optional)</label>
                <input
                  style={inputStyle}
                  value={formData.location}
                  onChange={(e) => setFormData({ ...formData, location: e.target.value })}
                />
                {creating && (
                  <>
                    <label style={labelStyle}>Repeat</label>
                    <select
                      style={inputStyle}
                      value={formRecurrence}
                      onChange={(e) =>
                        setFormRecurrence(e.target.value as typeof formRecurrence)
                      }
                    >
                      {RECURRENCE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    {formRecurrence === 'custom' && (
                      <div
                        style={{
                          marginBottom: 12,
                          padding: 10,
                          background: '#1a2230',
                          border: '1px solid #2f3a4d',
                          borderRadius: 8,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            marginBottom: customUnit === 'week' ? 10 : 0,
                          }}
                        >
                          <span style={{ fontSize: 13, color: '#d1d5db' }}>Repeat every</span>
                          <input
                            type="number"
                            min={1}
                            value={customInterval}
                            onChange={(e) =>
                              setCustomInterval(Math.max(1, parseInt(e.target.value, 10) || 1))
                            }
                            style={{ ...inputStyle, width: 56, marginBottom: 0 }}
                          />
                          <select
                            value={customUnit}
                            onChange={(e) => setCustomUnit(e.target.value as typeof customUnit)}
                            style={{ ...inputStyle, width: 'auto', marginBottom: 0, flex: 1 }}
                          >
                            {CUSTOM_RECURRENCE_UNITS.map((u) => (
                              <option key={u.value} value={u.value}>
                                {u.label}
                                {customInterval > 1 ? 's' : ''}
                              </option>
                            ))}
                          </select>
                        </div>
                        {customUnit === 'week' && (
                          <div style={{ display: 'flex', gap: 4, marginBottom: 10 }}>
                            {WEEKDAY_OPTIONS.map((d) => {
                              const selected = customByDay.includes(d.code);
                              return (
                                <button
                                  key={d.code}
                                  type="button"
                                  onClick={() => toggleCustomByDay(d.code)}
                                  title={d.code}
                                  style={{
                                    width: 26,
                                    height: 26,
                                    borderRadius: '50%',
                                    border: selected ? '1px solid #60a5fa' : '1px solid #3a3a3a',
                                    background: selected ? '#60a5fa' : '#2a2a2a',
                                    color: selected ? '#0b1220' : '#d1d5db',
                                    fontSize: 11,
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                    padding: 0,
                                  }}
                                >
                                  {d.label}
                                </button>
                              );
                            })}
                          </div>
                        )}
                        <div style={{ fontSize: 13, color: '#d1d5db', marginBottom: 6 }}>Ends</div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          <label
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              fontSize: 13,
                              color: '#d1d5db',
                              cursor: 'pointer',
                            }}
                          >
                            <input
                              type="radio"
                              checked={customEndType === 'never'}
                              onChange={() => setCustomEndType('never')}
                            />
                            Never
                          </label>
                          <label
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              fontSize: 13,
                              color: '#d1d5db',
                              cursor: 'pointer',
                            }}
                          >
                            <input
                              type="radio"
                              checked={customEndType === 'date'}
                              onChange={() => setCustomEndType('date')}
                            />
                            On
                            <input
                              type="date"
                              value={customEndDate}
                              onChange={(e) => {
                                setCustomEndDate(e.target.value);
                                setCustomEndType('date');
                              }}
                              style={{ ...inputStyle, width: 150, marginBottom: 0 }}
                            />
                          </label>
                          <label
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              fontSize: 13,
                              color: '#d1d5db',
                              cursor: 'pointer',
                            }}
                          >
                            <input
                              type="radio"
                              checked={customEndType === 'count'}
                              onChange={() => setCustomEndType('count')}
                            />
                            After
                            <input
                              type="number"
                              min={1}
                              value={customEndCount}
                              onChange={(e) => {
                                setCustomEndCount(Math.max(1, parseInt(e.target.value, 10) || 1));
                                setCustomEndType('count');
                              }}
                              style={{ ...inputStyle, width: 56, marginBottom: 0 }}
                            />
                            occurrences
                          </label>
                        </div>
                      </div>
                    )}
                  </>
                )}
                {(creating || editing) && (
                  <>
                    <label style={labelStyle}>Color (optional)</label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                      <button
                        type="button"
                        onClick={() => setFormCustomColor(null)}
                        style={{
                          padding: '4px 10px',
                          background: formCustomColor ? '#2a2a2a' : '#1f2937',
                          border: formCustomColor ? '1px solid #3a3a3a' : '1px solid #60a5fa',
                          color: '#d1d5db',
                          borderRadius: 12,
                          fontSize: 11,
                          cursor: 'pointer',
                        }}
                        title="Use automatic color rules"
                      >
                        Auto
                      </button>
                      {COLOR_SWATCHES.map((color) => {
                        const selected = formCustomColor === color;
                        return (
                          <button
                            key={color}
                            type="button"
                            onClick={() => setFormCustomColor(color)}
                            title={color}
                            aria-label={'Pick color ' + color}
                            style={{
                              width: 18,
                              height: 18,
                              borderRadius: '50%',
                              border: selected ? '2px solid #f5f5f5' : '1px solid #3a3a3a',
                              outline: selected ? '1px solid #111' : 'none',
                              background: color,
                              cursor: 'pointer',
                              padding: 0,
                            }}
                          />
                        );
                      })}
                    </div>
                  </>
                )}
                <div style={{ marginTop: 8 }}>
                  {saveError && (
                    <div style={{ color: '#ff8a8a', fontSize: 12, marginBottom: 8 }}>{saveError}</div>
                  )}
                  <button style={buttonPrimary} onClick={handleSave}>
                    Save
                  </button>
                  <button
                    style={buttonSecondary}
                    onClick={() => {
                      closeModal();
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </>
            ) : (
              selectedEvent && (
                <>
                  <div
                    style={{
                      fontSize: 11,
                      color: selectedEvent.source === 'Outlook' ? OUTLOOK_COLOR : GOOGLE_COLOR,
                      marginBottom: 6,
                      fontWeight: 600,
                    }}
                  >
                    {selectedEvent.source}
                  </div>
                  <h2 style={{ fontSize: 18, marginBottom: 12 }}>{selectedEvent.title}</h2>
                  <div style={{ fontSize: 14, color: '#aaa', marginBottom: 6 }}>
                    {selectedEvent.start.toLocaleString()} to {selectedEvent.end.toLocaleString()}
                  </div>
                  {selectedEvent.location && (
                    <div style={{ fontSize: 14, color: '#aaa', marginBottom: 12 }}>
                      {selectedEvent.location}
                    </div>
                  )}
                  {selectedEvent.attendees && selectedEvent.attendees.length > 0 && (
                    <div style={{ fontSize: 14, color: '#aaa', marginBottom: 12 }}>
                      <div style={{ fontSize: 12, color: '#666', marginBottom: 4 }}>
                        Attendees ({selectedEvent.attendees.length})
                      </div>
                      {selectedEvent.attendees.map((email) => (
                        <div key={email}>
                          {email}
                          {email.toLowerCase() === MY_EMAIL.toLowerCase() ? ' (you)' : ''}
                        </div>
                      ))}
                    </div>
                  )}
                  {selectedEventMeetingLink && (
                    <a
                      href={selectedEventMeetingLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{
                        display: 'block',
                        fontSize: 13,
                        color: '#6ea8fe',
                        marginBottom: 12,
                        wordBreak: 'break-all',
                        textDecoration: 'underline',
                      }}
                    >
                      {selectedEventMeetingLink}
                    </a>
                  )}
                  {selectedEvent.source === 'Outlook' && (
                    <div style={{ fontSize: 12, color: '#666', marginBottom: 12 }}>
                      Outlook events are view-only.
                    </div>
                  )}
                  <div style={{ marginTop: 12 }}>
                    {selectedEventMeetingLink && (
                      <button
                        style={buttonPrimary}
                        onClick={() => window.open(selectedEventMeetingLink, '_blank')}
                      >
                        Join
                      </button>
                    )}
                    {selectedEvent.source === 'Google' && (
                      <>
                        <button
                          style={buttonPrimary}
                          onClick={() => startEdit(selectedEvent)}
                          disabled={selectedEvent.pending}
                        >
                          Edit
                        </button>
                        <button
                          style={buttonDanger}
                          onClick={() => startDelete(selectedEvent)}
                          disabled={selectedEvent.pending}
                        >
                          {selectedEvent.pending ? 'Syncing...' : 'Delete'}
                        </button>
                      </>
                    )}
                    <button style={buttonSecondary} onClick={closeModal}>
                      Close
                    </button>
                  </div>
                </>
              )
            )}
          </div>
        </div>
      )}
    </main>
  );
}
