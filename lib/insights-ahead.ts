/**
 * Insights' Focus and Up next sections (docs/insights.md): pure derivations from what Atlas already holds.
 *
 * Focus reads the calendar. A working day's time between 8 and 6 that no event covers, in stretches of 90
 * minutes or more, is unbroken time: room for deep work. Events titled as focus time ("Focus", "Deep work",
 * "Heads down") are protected, so they don't break it, and they are counted by life area. A morning held is
 * a working day with nothing on the calendar before 10. Nothing here guesses what the person actually did in
 * that time; the page says what it measures.
 *
 * Up next is what is queued: Ready tasks (in the order they'd be picked up) and what is coming with a time
 * (dated to-dos and chores, and calendar events).
 */
import type { CalendarEvent, NextAction } from "@/lib/contracts";
import type { WorkItem } from "@/lib/work";

/** Event titles that protect time instead of taking it. */
export const FOCUS_TITLE = /\b(focus|deep work|heads[- ]?down|no meetings?|maker time)\b/i;
/** The shortest free stretch that counts as unbroken. */
export const FOCUS_GAP_MIN = 90;
/** How many rows each Up next list shows. */
export const UP_NEXT_MAX = 5;
const MIN = 60_000;

export type Span = { start: number; end: number; title: string; calendar?: string | null };
/**
 * One working day: its 8-to-6 window and the 10 o'clock line, as instants. A day still to come, or one the
 * calendar Atlas holds doesn't reach (before it was connected), isn't counted: an empty calendar there would read
 * as a free day.
 */
export type FocusWindow = { date: string; label: string; from: number; to: number; morning: number; future: boolean; known?: boolean };

export type InsightFocus = {
  /** unbroken hours per working day, Monday to Friday (days still to come, and days the calendar doesn't reach, are null) */
  byDay: { date: string; label: string; hours: number | null }[];
  /** unbroken hours this week so far */
  hours: number;
  /** working days so far with nothing before 10, of how many (the days counted) */
  mornings: { clear: number; of: number };
  /** working days so far the calendar doesn't reach, left out */
  uncounted: number;
  /** time booked as focus this week so far, by life area */
  blocks: { area: string; hours: number }[];
};

export type UpNextTask = { id: string; title: string; href: string; area: string | null; targetDate: string | null };
export type UpNextComing = {
  id: string;
  kind: "task" | "event";
  title: string;
  href?: string;
  external?: boolean;
  at: string;
  /** a date-only deadline (no time of day) */
  allDay: boolean;
  source?: string;
};
export type InsightUpNext = {
  /** Ready tasks, first to pick up first; null when Atlas tasks aren't available to this person */
  ready: { items: UpNextTask[]; total: number } | null;
  /** what is coming with a time: dated to-dos and chores, and calendar events, soonest first */
  coming: UpNextComing[];
};
export type InsightAhead = { focus: InsightFocus | null; upNext: InsightUpNext };

const halfHours = (minutes: number) => Math.round(minutes / 30) / 2;

export const isFocusBlock = (title: string) => FOCUS_TITLE.test(title);

/** Spans clipped to [from, to], merged where they touch or overlap. */
function covered(spans: readonly Span[], from: number, to: number): { start: number; end: number }[] {
  const parts = spans
    .map((s) => ({ start: Math.max(s.start, from), end: Math.min(s.end, to) }))
    .filter((s) => s.end > s.start)
    .sort((a, b) => a.start - b.start);
  const out: { start: number; end: number }[] = [];
  for (const p of parts) {
    const last = out.at(-1);
    if (last && p.start <= last.end) last.end = Math.max(last.end, p.end);
    else out.push({ ...p });
  }
  return out;
}

/** One day: unbroken minutes in the window, and whether the morning was clear. Focus blocks don't count as busy. */
export function focusDay(spans: readonly Span[], w: Pick<FocusWindow, "from" | "to" | "morning">): { minutes: number; morningClear: boolean } {
  const busy = covered(
    spans.filter((s) => !isFocusBlock(s.title)),
    w.from,
    w.to,
  );
  let minutes = 0;
  let at = w.from;
  for (const b of [...busy, { start: w.to, end: w.to }]) {
    const gap = (b.start - at) / MIN;
    if (gap >= FOCUS_GAP_MIN) minutes += gap;
    at = Math.max(at, b.end);
  }
  return { minutes: Math.round(minutes), morningClear: !busy.some((b) => b.start < w.morning) };
}

/** The same event read from two places (the recorded slice and the live calendar) counts once. */
export function dedupeSpans(spans: readonly Span[]): Span[] {
  const byKey = new Map<string, Span>();
  for (const s of spans) {
    const key = `${s.start}|${s.title.trim().toLowerCase()}`;
    const had = byKey.get(key);
    if (!had || s.end > had.end) byKey.set(key, s);
  }
  return [...byKey.values()];
}

/**
 * The week's Focus from its working days and the calendar's events. `areaOf` names the life area an event
 * belongs to (the values' calendars and keywords), or null.
 */
export function focusWeek(days: readonly FocusWindow[], spans: readonly Span[], areaOf: (s: Span) => string | null): InsightFocus {
  const all = dedupeSpans(spans);
  const past = days.filter((d) => !d.future && d.known !== false);
  const per = days.map((d) => (past.includes(d) ? focusDay(all, d) : null));
  const byArea = new Map<string, number>();
  for (const s of all) {
    if (!isFocusBlock(s.title)) continue;
    const minutes = past.reduce((sum, d) => sum + Math.max(0, Math.min(s.end, d.to) - Math.max(s.start, d.from)) / MIN, 0);
    if (minutes <= 0) continue;
    const area = areaOf(s) ?? "Other";
    byArea.set(area, (byArea.get(area) ?? 0) + minutes);
  }
  return {
    byDay: days.map((d, i) => ({ date: d.date, label: d.label, hours: per[i] ? halfHours(per[i]!.minutes) : null })),
    hours: halfHours(per.reduce((sum, p) => sum + (p?.minutes ?? 0), 0)),
    mornings: { clear: per.filter((p) => p?.morningClear).length, of: past.length },
    uncounted: days.filter((d) => !d.future && d.known === false).length,
    blocks: [...byArea]
      .map(([area, minutes]) => ({ area, hours: halfHours(minutes) }))
      .filter((b) => b.hours > 0)
      .sort((a, b) => b.hours - a.hours || a.area.localeCompare(b.area)),
  };
}

/** Ready tasks in the order they'd be picked up: the nearest target date first, then the queue's own order. */
export function readyQueue(
  items: readonly WorkItem[],
  areaTitle: (item: WorkItem) => string | null,
  max = UP_NEXT_MAX,
): { items: UpNextTask[]; total: number } {
  const ready = items
    .filter((i) => i.status === "ready" && !i.archived && i.kind !== "area" && i.kind !== "conversation" && i.kind !== "note")
    .sort(
      (a, b) =>
        (a.targetDate ?? "9999").localeCompare(b.targetDate ?? "9999") ||
        a.sortOrder - b.sortOrder ||
        (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0),
    );
  return {
    items: ready
      .slice(0, max)
      .map((i) => ({ id: i.id, title: i.title, href: `/areas?item=${encodeURIComponent(i.id)}`, area: areaTitle(i), targetDate: i.targetDate })),
    total: ready.length,
  };
}

/**
 * What is coming with a time, soonest first: open to-dos and chores with a due time from now on (or due on a
 * day from today on), and timed calendar events that haven't started, over the next week.
 */
export function comingUp(actions: readonly NextAction[], events: readonly CalendarEvent[], now: Date, max = UP_NEXT_MAX): UpNextComing[] {
  const horizon = now.getTime() + 7 * 86_400_000;
  const seen = new Set<string>();
  const tasks: UpNextComing[] = actions.flatMap((a) => {
    if (a.status !== "open" || !a.dueAt || seen.has(a.id)) return [];
    seen.add(a.id);
    const t = Date.parse(a.dueAt);
    // A date-only deadline is stored as the end of its day, so one due today is still ahead.
    if (!Number.isFinite(t) || t < now.getTime() || t > horizon) return [];
    return [
      {
        id: a.id,
        kind: "task" as const,
        title: a.title,
        href: a.href,
        ...(a.external ? { external: true } : {}),
        at: a.dueAt,
        allDay: !!a.dueIsDate,
        source: a.sourceLabel,
      },
    ];
  });
  const timed: UpNextComing[] = events.flatMap((e) => {
    const t = Date.parse(e.startsAt);
    if (e.allDay || !Number.isFinite(t) || t < now.getTime() || t > horizon || seen.has(`event:${e.id}`)) return [];
    seen.add(`event:${e.id}`);
    return [
      { id: `event:${e.id}`, kind: "event" as const, title: e.title, ...(e.href ? { href: e.href } : {}), at: e.startsAt, allDay: false, source: e.calendar },
    ];
  });
  return [...tasks, ...timed].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.title.localeCompare(b.title)).slice(0, max);
}
