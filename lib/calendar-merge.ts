import type { CalendarEvent } from "./contracts";

/**
 * One list of household calendar events from several sources (Skylight, Home Assistant).
 *
 * The same Google event can reach Atlas twice: Skylight syncs the family Google calendar and Home Assistant's
 * Google integration reads it too. Two rows are treated as one event only when identity proves it:
 *
 * 1. the same row id for the same interval (an exact repeat of one occurrence), or
 * 2. both carry the provider's event uid (`externalUid`) and the uids name the same event, AND the occurrence
 *    interval is identical (same all-day flag, start and end).
 *
 * Titles and times alone never merge anything: two different events at the same time with the same name stay two.
 * The first row wins (callers pass Skylight first, since its rows are editable); the rows folded into it are kept
 * in `alsoFrom` so the provenance (source, id, calendar, uid) is not lost.
 */
export function mergeCalendarEvents(...lists: ReadonlyArray<readonly CalendarEvent[] | undefined>): CalendarEvent[] {
  const out: CalendarEvent[] = [];
  const byId = new Set<string>();
  const byIdentity = new Map<string, number[]>();
  // Recurrence ids already in each output row: two occurrences of one series moved onto the same interval share the
  // series uid and interval but keep different recurrence ids, and stay two rows.
  const recurrences = new Map<number, Set<string>>();
  const fits = (i: number, e: CalendarEvent) => {
    const seen = recurrences.get(i);
    // Within one source the uid must match exactly: Skylight's per-occurrence ids (`<series>_<date>`) of two
    // occurrences moved onto one interval share a series form but are two events.
    const kept = out[i]!;
    if (kept.source === e.source && kept.externalUid !== e.externalUid) return false;
    return !e.recurrenceId || !seen?.size || seen.has(e.recurrenceId);
  };
  for (const list of lists) {
    for (const e of list ?? []) {
      // Row ids are not occurrence ids everywhere (HA builds `ha:<calendar>:<uid>:` for every occurrence of a series
      // without a recurrence id), so an exact repeat is the same id AND the same interval.
      const repeat = `${e.id}|${interval(e)}`;
      if (byId.has(repeat)) continue;
      byId.add(repeat);
      const keys = identityKeys(e);
      const hit = keys.flatMap((k) => byIdentity.get(k) ?? []).find((i) => fits(i, e));
      if (hit !== undefined) {
        const kept = out[hit]!;
        out[hit] = {
          ...kept,
          alsoFrom: [
            ...(kept.alsoFrom ?? []),
            {
              source: e.source,
              id: e.id,
              ...(e.calendar ? { calendar: e.calendar } : {}),
              ...(e.externalUid ? { externalUid: e.externalUid } : {}),
            },
          ],
        };
        if (e.recurrenceId) recurrences.set(hit, (recurrences.get(hit) ?? new Set()).add(e.recurrenceId));
        continue;
      }
      const at = out.push(e) - 1;
      if (e.recurrenceId) recurrences.set(at, new Set([e.recurrenceId]));
      for (const k of keys) byIdentity.set(k, [...(byIdentity.get(k) ?? []), at]);
    }
  }
  return out;
}

const GOOGLE_SUFFIX = "@google.com";

/**
 * The forms one provider uid can take across sources. Home Assistant reports Google's iCalUID (`<id>@google.com`);
 * Skylight reports the Google event id (`<id>`, or `<id>_<YYYYMMDD>[T<HHMMSS>Z]` for one occurrence of a recurring
 * event). All of them name the same Google event; the interval check keeps occurrences apart.
 */
export function uidForms(uid: string | undefined): string[] {
  const u = uid?.trim();
  if (!u) return [];
  const forms = new Set([u]);
  const base = u.toLowerCase().endsWith(GOOGLE_SUFFIX) ? u.slice(0, -GOOGLE_SUFFIX.length) : u;
  if (base) forms.add(base);
  const occurrence = base.match(/^(.+)_\d{8}(?:T\d{6}Z?)?$/);
  if (occurrence?.[1]) forms.add(occurrence[1]);
  return [...forms];
}

function instant(v: string | undefined, allDay: boolean): string {
  if (!v) return "";
  if (allDay) return v.slice(0, 10);
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : v;
}

/** The occurrence interval: all-day flag, start and end (instants for timed events, days for all-day ones). */
function interval(e: CalendarEvent): string {
  const allDay = Boolean(e.allDay);
  return `${allDay ? "d" : "t"}|${instant(e.startsAt, allDay)}|${instant(e.endsAt, allDay)}`;
}

/** Keys that prove identity: provider uid form + exact occurrence interval. No uid, no key. */
function identityKeys(e: CalendarEvent): string[] {
  const at = interval(e);
  return uidForms(e.externalUid).map((u) => `${u}|${at}`);
}
