import "server-only";
import { and, eq, gte, lte } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { can } from "@/server/access";
import type { CurrentUser } from "@/server/auth";
import { getPreferences } from "@/server/settings";
import { homeSelection } from "@/server/sources";
import { visibleEvents } from "@/server/smart/data";
import { areaFor, listValues } from "@/server/values/store";
import { listItems } from "@/server/work/store";
import { weekStart } from "@/server/insights/store";
import { addDays, localDate, localTimeToInstant } from "@/lib/time";
import { comingUp, focusWeek, readyQueue, type FocusWindow, type InsightAhead, type Span } from "@/lib/insights-ahead";

const TA = schema.timeAllocation;
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];

/**
 * Insights' Focus and Up next (lib/insights-ahead.ts). Focus reads the calendar as Atlas holds it: what was
 * recorded for time allocation this week, plus the events the cached calendars show now (the rest of today).
 * A day neither reaches is left out rather than read as free. With no calendar at all it is null, and the page
 * says so. Up next reads the Ready queue and the cached
 * sources' dated items. Local only: no fetch, no model.
 */
export async function insightAhead(user: CurrentUser, now = new Date()): Promise<InsightAhead> {
  const tz = getPreferences().timezone;
  const today = localDate(now, tz);
  const start = weekStart(today);
  const events = visibleEvents(user, now);
  const recorded = getDb()
    .select({ ts: TA.ts, minutes: TA.minutes, title: TA.title, calendar: TA.calendar })
    .from(TA)
    .where(and(eq(TA.userId, user.id), eq(TA.source, "calendar"), gte(TA.day, start), lte(TA.day, addDays(start, 4))))
    .all();

  let focus: InsightAhead["focus"] = null;
  if (events.length || recorded.length) {
    const spans: Span[] = [
      ...recorded.map((r) => ({ start: Date.parse(r.ts), end: Date.parse(r.ts) + r.minutes * 60_000, title: r.title, calendar: r.calendar })),
      ...events.flatMap((e) =>
        e.allDay || !e.endsAt ? [] : [{ start: Date.parse(e.startsAt), end: Date.parse(e.endsAt), title: e.title, calendar: e.calendar ?? null }],
      ),
    ].filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start);
    // What the calendar reaches: the days time was recorded for, and from the first day the cached calendars hold.
    const recordedDays = new Set(recorded.map((r) => localDate(new Date(r.ts), tz)));
    const firstCached = events.map((e) => localDate(new Date(e.startsAt), tz)).sort()[0];
    const days: FocusWindow[] = WEEKDAYS.map((label, i) => {
      const date = addDays(start, i);
      return {
        date,
        label,
        from: localTimeToInstant(date, "08:00", tz).getTime(),
        to: localTimeToInstant(date, "18:00", tz).getTime(),
        morning: localTimeToInstant(date, "10:00", tz).getTime(),
        future: date > today,
        known: recordedDays.has(date) || (firstCached !== undefined && firstCached <= date),
      };
    });
    const values = listValues(user.id);
    focus = focusWeek(days, spans, (s) => areaFor({ source: "calendar", title: s.title, calendar: s.calendar ?? null }, values));
  }

  let ready: InsightAhead["upNext"]["ready"] = null;
  if (can(user, "work.use")) {
    const items = listItems(user.id);
    const byId = new Map(items.map((i) => [i.id, i]));
    const areaTitle = (item: (typeof items)[number]) => {
      let cur = item;
      for (let n = 0; cur.parentId && n < 100; n++) cur = byId.get(cur.parentId) ?? cur;
      return cur.kind === "area" && cur.id !== item.id ? cur.title : null;
    };
    ready = readyQueue(items, areaTitle);
  }
  const { attention } = await homeSelection(user, { live: false });
  const coming = comingUp([...attention.today, ...attention.upcoming], events, now);
  return { focus, upNext: { ready, coming } };
}
