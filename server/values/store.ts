import "server-only";
import { and, asc, eq, gte, inArray, isNull, lte, notInArray } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { can } from "@/server/access";
import { audit } from "@/server/audit";
import type { CurrentUser } from "@/server/auth";
import { newId } from "@/server/crypto";
import { HttpError } from "@/server/http/errors";
import { getPreferences } from "@/server/settings";
import { visibleEvents } from "@/server/smart/data";
import { listWorkouts } from "@/server/workouts";
import { weekStart as weekOf } from "@/server/insights/store";
import { addDays, localDate, startOfLocalDay } from "@/lib/time";
import type { CalendarEvent } from "@/lib/contracts";
import {
  COUNTED_BY,
  type BalanceArea,
  type BalancePeriod,
  type BalanceView,
  type CommitmentList,
  type CommitmentPatch,
  type CommitmentView,
  type CountedBy,
  type LifeValue,
  type ValuesView,
  valuesPutSchema,
  commitmentCreateSchema,
  type CommitmentCreate,
} from "@/lib/values";

const V = schema.lifeValues;
const TA = schema.timeAllocation;
const C = schema.commitments;
const CC = schema.commitmentChecks;

/** A finished workout counts as this much time: sessions don't record how long they took. */
export const WORKOUT_MINUTES = 45;
/** Longer than this in one day isn't time spent (an event left running, a trip): it's left out. */
const MAX_EVENT_MINUTES = 12 * 60;

const tz = () => getPreferences().timezone;

function strings(json: string): string[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

// --- Values ---

function toValue(r: typeof V.$inferSelect): LifeValue {
  return {
    id: r.id,
    lifeArea: r.lifeArea,
    statement: r.statement,
    weight: r.weight,
    source: r.source === "import" ? "import" : "atlas",
    calendars: strings(r.calendarsJson),
    keywords: strings(r.keywordsJson),
    countsWorkouts: r.countsWorkouts,
  };
}

export function listValues(userId: string): LifeValue[] {
  return getDb().select().from(V).where(eq(V.userId, userId)).orderBy(asc(V.sort), asc(V.lifeArea)).all().map(toValue);
}

/** Replace the list (the editor saves it whole; an import uses the same shape). Weights add up to 100. */
export function putValues(user: CurrentUser, input: unknown, correlationId: string): ValuesView {
  const parsed = valuesPutSchema.safeParse(input);
  if (!parsed.success) throw new HttpError(400, "bad_values", parsed.error.issues[0]?.message ?? "Those values don't look right");
  const { values, source } = parsed.data;
  const db = getDb();
  const at = new Date().toISOString();
  db.transaction((tx) => {
    const existing = new Map(
      tx
        .select()
        .from(V)
        .where(eq(V.userId, user.id))
        .all()
        .map((r) => [r.lifeArea.toLowerCase(), r]),
    );
    const keep: string[] = [];
    for (const [sort, v] of values.entries()) {
      const fields = {
        lifeArea: v.lifeArea,
        statement: v.statement,
        weight: v.weight,
        sort,
        source,
        calendarsJson: JSON.stringify(v.calendars),
        keywordsJson: JSON.stringify(v.keywords),
        countsWorkouts: v.countsWorkouts,
        updatedAt: at,
      };
      const was = existing.get(v.lifeArea.toLowerCase());
      if (was) {
        tx.update(V).set(fields).where(eq(V.id, was.id)).run();
        keep.push(was.id);
      } else {
        const id = newId("val");
        tx.insert(V)
          .values({ id, userId: user.id, ...fields })
          .run();
        keep.push(id);
      }
    }
    if (keep.length)
      tx.delete(V)
        .where(and(eq(V.userId, user.id), notInArray(V.id, keep)))
        .run();
    else tx.delete(V).where(eq(V.userId, user.id)).run();
  });
  audit({
    actor: user.id,
    action: "values.save",
    source: "values",
    sourceRecord: user.id,
    result: "ok",
    correlationId,
    detail: { count: values.length, source },
  });
  return { values: listValues(user.id) };
}

// --- Where time went ---

type Slice = { ref: string; day: string; ts: string; minutes: number; title: string; calendar: string | null };

/** A timed event cut at each local midnight, and at now (time still to come isn't spent yet). */
export function eventSlices(e: CalendarEvent, timeZone: string, now: Date): Slice[] {
  if (e.allDay || !e.endsAt) return [];
  const start = Date.parse(e.startsAt);
  const end = Math.min(Date.parse(e.endsAt), now.getTime());
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
  const out: Slice[] = [];
  let day = localDate(new Date(start), timeZone);
  for (let i = 0; i < 8; i++) {
    const a = Math.max(start, startOfLocalDay(day, timeZone).getTime());
    const b = Math.min(end, startOfLocalDay(addDays(day, 1), timeZone).getTime());
    if (b > a) {
      const minutes = Math.round((b - a) / 60_000);
      if (minutes > 0 && minutes <= MAX_EVENT_MINUTES)
        out.push({
          ref: e.id.slice(0, 200),
          day,
          ts: new Date(a).toISOString(),
          minutes,
          title: e.title.slice(0, 200),
          calendar: e.calendar?.slice(0, 120) ?? null,
        });
    }
    if (b >= end) break;
    day = addDays(day, 1);
  }
  return out;
}

/**
 * Record where this person's time went: each calendar event they can see, per local day it touched (up to
 * now), and each finished workout. Run hourly, and before a balance is read. Events that have left the
 * calendar drop out of the days the calendar still covers.
 */
export function recordTime(user: CurrentUser, now = new Date()) {
  const timeZone = tz();
  const today = localDate(now, timeZone);
  const db = getDb();
  const at = now.toISOString();
  const events = visibleEvents(user, now);
  const slices = events.flatMap((e) => eventSlices(e, timeZone, now)).filter((s) => s.day <= today);
  const workouts = can(user, "workouts.use")
    ? listWorkouts(user.id)
        .filter((w) => w.session.status === "completed" && w.session.date <= today)
        .map((w) => ({ ref: w.id, day: w.session.date, ts: startOfLocalDay(w.session.date, timeZone).toISOString(), title: w.session.title }))
    : [];
  db.transaction((tx) => {
    const upsert = (source: "calendar" | "workout", s: Omit<Slice, "calendar"> & { calendar?: string | null }) =>
      tx
        .insert(TA)
        .values({ userId: user.id, source, ref: s.ref, day: s.day, ts: s.ts, minutes: s.minutes, title: s.title, calendar: s.calendar ?? null, updatedAt: at })
        .onConflictDoUpdate({
          target: [TA.userId, TA.source, TA.ref, TA.day],
          set: { ts: s.ts, minutes: s.minutes, title: s.title, calendar: s.calendar ?? null, updatedAt: at },
        })
        .run();
    for (const s of slices) upsert("calendar", s);
    for (const w of workouts) upsert("workout", { ...w, minutes: WORKOUT_MINUTES });

    // What the calendar covers now and no longer shows was moved or deleted. With nothing cached (a sync
    // failing), keep what was recorded.
    if (events.length) {
      const first = events.map((e) => localDate(new Date(e.startsAt), timeZone)).sort()[0]!;
      const covered = tx
        .select({ ref: TA.ref, day: TA.day })
        .from(TA)
        .where(and(eq(TA.userId, user.id), eq(TA.source, "calendar"), gte(TA.day, first), lte(TA.day, today)))
        .all();
      const live = new Set(slices.map((s) => `${s.ref}|${s.day}`));
      for (const r of covered)
        if (!live.has(`${r.ref}|${r.day}`))
          tx.delete(TA)
            .where(and(eq(TA.userId, user.id), eq(TA.source, "calendar"), eq(TA.ref, r.ref), eq(TA.day, r.day)))
            .run();
    }
    const done = new Set(workouts.map((w) => w.ref));
    const recorded = tx
      .select({ ref: TA.ref })
      .from(TA)
      .where(and(eq(TA.userId, user.id), eq(TA.source, "workout")))
      .all();
    const gone = recorded.map((r) => r.ref).filter((r) => !done.has(r));
    if (gone.length && can(user, "workouts.use"))
      tx.delete(TA)
        .where(and(eq(TA.userId, user.id), eq(TA.source, "workout"), inArray(TA.ref, gone)))
        .run();
  });
  return slices.length + workouts.length;
}

/** People whose time is recorded and whose week is written up: everyone with the brief, not disabled. */
export function activeUserIds(): string[] {
  return getDb()
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(isNull(schema.users.disabledAt))
    .all()
    .map((r) => r.id);
}

type Row = typeof TA.$inferSelect;

/** Which life area a recorded slice counts toward: workouts to the area marked for them, then calendar name, then a title keyword. */
export function areaFor(r: Pick<Row, "source" | "title" | "calendar">, values: LifeValue[]): string | null {
  if (r.source === "workout") return values.find((v) => v.countsWorkouts)?.lifeArea ?? null;
  const cal = r.calendar?.toLowerCase();
  if (cal) {
    const v = values.find((x) => x.calendars.some((c) => c.toLowerCase() === cal));
    if (v) return v.lifeArea;
  }
  const title = r.title.toLowerCase();
  return values.find((x) => x.keywords.some((k) => title.includes(k.toLowerCase())))?.lifeArea ?? null;
}

/** Whole percents that add up to exactly 100 (largest remainder). */
export function shares(minutes: number[]): number[] {
  const total = minutes.reduce((a, b) => a + b, 0);
  if (!total) return minutes.map(() => 0);
  const raw = minutes.map((m) => (m / total) * 100);
  const out = raw.map(Math.floor);
  let left = 100 - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) {
    if (left <= 0) break;
    out[i]!++;
    left--;
  }
  return out;
}

function rows(userId: string, start: string, end: string): Row[] {
  return getDb()
    .select()
    .from(TA)
    .where(and(eq(TA.userId, userId), gte(TA.day, start), lte(TA.day, end)))
    .all();
}

/** Each life area's share of the sorted time against its weight, the alignment score and the biggest gap. */
export function balance(user: CurrentUser, period: BalancePeriod, now = new Date(), opts: { record?: boolean } = {}): BalanceView {
  if (opts.record !== false) recordTime(user, now);
  const end = localDate(now, tz());
  const start = period === "week" ? weekOf(end) : addDays(weekOf(end), -21);
  const values = listValues(user.id);
  const mins = new Map(values.map((v) => [v.lifeArea, 0]));
  const unsorted = new Map<string, number>();
  let unsortedMinutes = 0;
  for (const r of rows(user.id, start, end)) {
    const area = areaFor(r, values);
    if (area) mins.set(area, (mins.get(area) ?? 0) + r.minutes);
    else {
      unsortedMinutes += r.minutes;
      const k = r.calendar ?? "No calendar";
      unsorted.set(k, (unsorted.get(k) ?? 0) + r.minutes);
    }
  }
  const sortedMinutes = [...mins.values()].reduce((a, b) => a + b, 0);
  const pct = shares(values.map((v) => mins.get(v.lifeArea) ?? 0));
  const areas: BalanceArea[] = values.map((v, i) => ({
    lifeArea: v.lifeArea,
    minutes: mins.get(v.lifeArea) ?? 0,
    share: pct[i]!,
    weight: v.weight,
    gap: sortedMinutes ? pct[i]! - v.weight : 0,
  }));
  const counted = values.length > 0 && sortedMinutes > 0;
  const alignment = counted ? Math.max(0, Math.round(100 - areas.reduce((a, x) => a + Math.abs(x.gap), 0) / 2)) : null;
  let biggestGap: BalanceView["biggestGap"] = null;
  if (counted) {
    const top = [...areas].sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap) || b.weight - a.weight)[0];
    if (top && top.gap !== 0) {
      const when = period === "week" ? "this week" : "these four weeks";
      biggestGap = {
        lifeArea: top.lifeArea,
        gap: top.gap,
        text:
          top.gap < 0
            ? `${top.lifeArea} is ${top.weight}% of what you value but got ${top.share}% of your time ${when}.`
            : `${top.lifeArea} took ${top.share}% of your time ${when}, more than the ${top.weight}% you give it.`,
      };
    }
  }
  return {
    period,
    start,
    end,
    areas,
    sortedMinutes,
    unsortedMinutes,
    unsortedCalendars: [...unsorted.entries()]
      .map(([calendar, minutes]) => ({ calendar, minutes }))
      .sort((a, b) => b.minutes - a.minutes)
      .slice(0, 5),
    alignment,
    biggestGap,
  };
}

// --- Commitments ---

function counted(c: typeof C.$inferSelect): CountedBy {
  return (COUNTED_BY as readonly string[]).includes(c.countedBy) ? (c.countedBy as CountedBy) : "manual";
}

/** The days of the week each counted (one entry per time it counted), oldest first. */
function countedDays(user: CurrentUser, c: typeof C.$inferSelect, start: string, end: string, checks: Map<string, string[]>): string[] {
  const by = counted(c);
  if (by === "manual") return (checks.get(c.id) ?? []).filter((d) => d >= start && d <= end).sort();
  if (by === "workouts") {
    if (!can(user, "workouts.use")) return [];
    return listWorkouts(user.id)
      .map((w) => w.session)
      .filter((s) => s.status === "completed" && s.date >= start && s.date <= end)
      .map((s) => s.date)
      .sort();
  }
  const words = (c.match ?? "").toLowerCase().trim();
  if (!words) return [];
  const seen = new Map<string, string>();
  for (const r of rows(user.id, start, end)) if (r.source === "calendar" && r.title.toLowerCase().includes(words) && !seen.has(r.ref)) seen.set(r.ref, r.day);
  return [...seen.values()].sort();
}

function toCommitment(user: CurrentUser, c: typeof C.$inferSelect, start: string, end: string, checks: Map<string, string[]>): CommitmentView {
  const days = countedDays(user, c, start, end, checks);
  return {
    id: c.id,
    title: c.title,
    lifeArea: c.lifeArea,
    targetPerWeek: c.targetPerWeek,
    countedBy: counted(c),
    match: c.match,
    count: days.length,
    reachedOn: days.length >= c.targetPerWeek ? days[c.targetPerWeek - 1]! : null,
    checked: counted(c) === "manual" ? days : [],
  };
}

/**
 * When a commitment reached its target, for the sky's aurora: the tick that did it, the start of the event
 * that did it, or (for workouts, which keep only a day) null.
 */
export function commitmentReachedAt(userId: string, c: CommitmentView, timeZone: string): string | null {
  if (!c.reachedOn) return null;
  if (c.countedBy === "manual")
    return (
      getDb()
        .select({ at: CC.createdAt })
        .from(CC)
        .where(and(eq(CC.commitmentId, c.id), eq(CC.day, c.reachedOn)))
        .get()?.at ?? null
    );
  if (c.countedBy === "calendar" && c.match) {
    const words = c.match.toLowerCase();
    const hit = getDb()
      .select({ ts: TA.ts, title: TA.title })
      .from(TA)
      .where(and(eq(TA.userId, userId), eq(TA.source, "calendar"), eq(TA.day, c.reachedOn)))
      .all()
      .filter((r) => r.title.toLowerCase().includes(words))
      .sort((a, b) => (a.ts < b.ts ? -1 : 1));
    return hit[0]?.ts ?? startOfLocalDay(c.reachedOn, timeZone).toISOString();
  }
  return null;
}

export function listCommitments(user: CurrentUser, now = new Date()): CommitmentList {
  const today = localDate(now, tz());
  const start = weekOf(today);
  const db = getDb();
  const list = db
    .select()
    .from(C)
    .where(and(eq(C.userId, user.id), isNull(C.archivedAt)))
    .orderBy(asc(C.sort), asc(C.createdAt))
    .all();
  const checks = new Map<string, string[]>();
  if (list.length)
    for (const r of db
      .select()
      .from(CC)
      .where(
        and(
          inArray(
            CC.commitmentId,
            list.map((c) => c.id),
          ),
          gte(CC.day, start),
          lte(CC.day, today),
        ),
      )
      .all())
      checks.set(r.commitmentId, [...(checks.get(r.commitmentId) ?? []), r.day]);
  return { start, today, commitments: list.map((c) => toCommitment(user, c, start, today, checks)) };
}

function ownedCommitment(userId: string, id: string) {
  const c = getDb().select().from(C).where(eq(C.id, id)).get();
  if (!c || c.userId !== userId) throw new HttpError(404, "not_found", "That commitment isn't here any more");
  return c;
}

export function createCommitment(user: CurrentUser, input: CommitmentCreate, correlationId: string, now = new Date()): CommitmentList {
  const v = commitmentCreateSchema.parse(input);
  const db = getDb();
  const count = db
    .select({ id: C.id })
    .from(C)
    .where(and(eq(C.userId, user.id), isNull(C.archivedAt)))
    .all().length;
  if (count >= 20) throw new HttpError(400, "too_many", "Twenty commitments is the most; archive one first");
  const id = newId("cmt");
  db.insert(C)
    .values({
      id,
      userId: user.id,
      title: v.title,
      lifeArea: v.lifeArea || null,
      targetPerWeek: v.targetPerWeek,
      countedBy: v.countedBy,
      match: v.countedBy === "calendar" ? v.match!.trim() : null,
      sort: count,
    })
    .run();
  audit({ actor: user.id, action: "commitment.create", source: "values", sourceRecord: id, result: "ok", correlationId });
  return listCommitments(user, now);
}

export function updateCommitment(user: CurrentUser, id: string, patch: CommitmentPatch, correlationId: string, now = new Date()): CommitmentList {
  const c = ownedCommitment(user.id, id);
  const countedBy = patch.countedBy ?? counted(c);
  const match = patch.match !== undefined ? patch.match?.trim() || null : c.match;
  if (countedBy === "calendar" && !match) throw new HttpError(400, "bad_commitment", "Say which words a calendar event's title has");
  getDb()
    .update(C)
    .set({
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.lifeArea !== undefined ? { lifeArea: patch.lifeArea || null } : {}),
      ...(patch.targetPerWeek !== undefined ? { targetPerWeek: patch.targetPerWeek } : {}),
      countedBy,
      match: countedBy === "calendar" ? match : null,
      ...(patch.archived !== undefined ? { archivedAt: patch.archived ? now.toISOString() : null } : {}),
      updatedAt: now.toISOString(),
    })
    .where(eq(C.id, id))
    .run();
  audit({
    actor: user.id,
    action: patch.archived ? "commitment.archive" : "commitment.update",
    source: "values",
    sourceRecord: id,
    result: "ok",
    correlationId,
  });
  return listCommitments(user, now);
}

/** Tick or untick a day of this week for a commitment kept by hand. */
export function checkCommitment(user: CurrentUser, id: string, body: { day: string; done: boolean }, now = new Date()): CommitmentList {
  const c = ownedCommitment(user.id, id);
  if (counted(c) !== "manual") throw new HttpError(400, "not_manual", "This one counts itself");
  const today = localDate(now, tz());
  if (body.day > today || body.day < weekOf(today)) throw new HttpError(400, "bad_day", "Tick a day of this week, up to today");
  const db = getDb();
  if (body.done) db.insert(CC).values({ commitmentId: id, day: body.day }).onConflictDoNothing().run();
  else
    db.delete(CC)
      .where(and(eq(CC.commitmentId, id), eq(CC.day, body.day)))
      .run();
  return listCommitments(user, now);
}
