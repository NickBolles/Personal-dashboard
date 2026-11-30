import "server-only";
import { and, desc, eq, gte, inArray, or } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { can } from "@/server/access";
import { audit } from "@/server/audit";
import type { CurrentUser } from "@/server/auth";
import { newId } from "@/server/crypto";
import { HttpError } from "@/server/http/errors";
import { getPreferences } from "@/server/settings";
import { latestBrief, parseDoc } from "@/server/brief/store";
import { recentJournal } from "@/server/brief/journal";
import { ensureMiscellaneous, event, insertItem, listItems, ownedItem, recordOp, undoOp, type OpOut } from "@/server/work/store";
import { listWorkouts } from "@/server/workouts";
import { BRIEF_LIMITS, type BriefDoc } from "@/lib/brief";
import { isClosed } from "@/lib/work";
import { addDays, localDate } from "@/lib/time";
import {
  INSIGHT_FROM_BLOCK,
  INSIGHT_KINDS,
  INSIGHT_STATUSES,
  type InsightAction,
  type InsightActionResult,
  type InsightKind,
  type InsightList,
  type InsightStatus,
  type InsightView,
  type InsightWeek,
} from "@/lib/insights";

const T = schema.insights;
type Row = typeof T.$inferSelect;
type Acted = { itemId: string; opId?: string };

const today = (now: Date) => localDate(now, getPreferences().timezone);

function list(json: string): string[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function acted(json: string): Acted[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.filter((x): x is Acted => !!x && typeof (x as Acted).itemId === "string") : [];
  } catch {
    return [];
  }
}

/** Lower case, letters and digits only: "Your best days start clear." and "your best days start clear" are one insight. */
export function dedupeKey(kind: InsightKind, title: string) {
  const norm = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .slice(0, 160);
  return `${kind}:${norm}`;
}

export function toView(r: Row): InsightView {
  return {
    id: r.id,
    kind: (INSIGHT_KINDS as readonly string[]).includes(r.kind) ? (r.kind as InsightKind) : "noticed",
    title: r.title,
    body: r.body,
    steps: list(r.stepsJson),
    ...(r.ask ? { ask: r.ask } : {}),
    status: (INSIGHT_STATUSES as readonly string[]).includes(r.status) ? (r.status as InsightStatus) : "open",
    date: r.date,
    briefId: r.briefId,
    blockId: r.blockId,
    ...(r.snoozeUntil ? { snoozeUntil: r.snoozeUntil } : {}),
    acted: acted(r.actedJson).map((a) => ({ itemId: a.itemId })),
    createdAt: r.createdAt,
  };
}

/**
 * Keep a brief's insight, idea and callout cards as insights. Idempotent: the same card (same kind and
 * title) is one row. A card still open takes the newer brief's wording and steps; one the person archived,
 * acted on or put off is left alone, so a rebuilt brief never brings back what they already dealt with.
 */
export function insightsFromBrief(userId: string, brief: { id: string; date: string; createdAt: string }, doc: Pick<BriefDoc, "blocks">) {
  const db = getDb();
  let added = 0;
  for (const b of doc.blocks ?? []) {
    const kind = INSIGHT_FROM_BLOCK[b.kind];
    if (!kind) continue;
    const title = (b.title?.trim() || b.text?.trim() || "").slice(0, BRIEF_LIMITS.blockTitle * 2);
    if (!title) continue;
    const body = b.title?.trim() ? (b.text?.trim() ?? "") : "";
    const steps = JSON.stringify((b.steps ?? []).slice(0, BRIEF_LIMITS.blockSteps));
    const key = dedupeKey(kind, title);
    const at = new Date().toISOString();
    const found = db
      .select()
      .from(T)
      .where(and(eq(T.userId, userId), eq(T.dedupeKey, key)))
      .get();
    if (found) {
      if (found.status === "open" && (found.briefId !== brief.id || found.blockId !== b.id))
        db.update(T)
          .set({ title, body, stepsJson: steps, ask: b.ask ?? null, briefId: brief.id, blockId: b.id, updatedAt: at })
          .where(eq(T.id, found.id))
          .run();
      continue;
    }
    db.insert(T)
      .values({
        id: newId("ins"),
        userId,
        kind,
        title,
        body,
        stepsJson: steps,
        ask: b.ask ?? null,
        source: "brief",
        briefId: brief.id,
        blockId: b.id,
        date: brief.date,
        dedupeKey: key,
        createdAt: brief.createdAt,
        updatedAt: at,
      })
      .onConflictDoNothing()
      .run();
    added++;
  }
  return added;
}

/** Today's brief may have been written before insights were kept: take its cards in on first read. */
function syncToday(userId: string, date: string) {
  const b = latestBrief(userId, date);
  if (b) insightsFromBrief(userId, b, parseDoc(b));
}

/** Waiting: open, or put off until a day that has come. */
function waiting(r: Pick<Row, "status" | "snoozeUntil">, day: string) {
  return r.status === "open" || (r.status === "later" && (!r.snoozeUntil || r.snoozeUntil <= day));
}

/** What the cards on Home and Insights show: waiting insights, newest first. `all` adds the rest of the last 30 days. */
export function listInsights(user: CurrentUser, opts: { status?: "open" | "all"; now?: Date } = {}): InsightList {
  const now = opts.now ?? new Date();
  const day = today(now);
  syncToday(user.id, day);
  const rows = getDb()
    .select()
    .from(T)
    .where(and(eq(T.userId, user.id), opts.status === "all" ? gte(T.date, addDays(day, -30)) : inArray(T.status, ["open", "later"])))
    .orderBy(desc(T.createdAt), desc(T.id))
    .all()
    .filter((r) => opts.status === "all" || waiting(r, day));
  return { insights: rows.map(toView), today: day };
}

/** Open insights for the sky (no sync: the sky reads, the list writes). */
export function waitingInsights(userId: string, day: string): InsightView[] {
  return getDb()
    .select()
    .from(T)
    .where(and(eq(T.userId, userId), or(eq(T.status, "open"), eq(T.status, "later"))))
    .orderBy(desc(T.createdAt))
    .all()
    .filter((r) => waiting(r, day) && r.date <= day)
    .map(toView);
}

function owned(userId: string, id: string): Row {
  const r = getDb()
    .select()
    .from(T)
    .where(and(eq(T.id, id), eq(T.userId, userId)))
    .get();
  if (!r) throw new HttpError(404, "not_found", "That insight isn't available");
  return r;
}

/**
 * Archive (never raised again), Later (back in tomorrow's brief), Act (the picked steps become tasks in
 * Ready, under the insight's area or Miscellaneous) or Reopen (the Undo of any of them: tasks Act made are
 * taken back while untouched).
 */
export function decideInsight(
  user: CurrentUser,
  id: string,
  body: { action: InsightAction; steps?: number[] },
  correlationId: string,
  now = new Date(),
): InsightActionResult {
  const r = owned(user.id, id);
  const at = now.toISOString();
  const db = getDb();
  const created: InsightActionResult["created"] = [];
  if (body.action === "archive" || body.action === "later") {
    db.update(T)
      .set({
        status: body.action === "archive" ? "archived" : "later",
        snoozeUntil: body.action === "later" ? addDays(today(now), 1) : null,
        decidedAt: at,
        updatedAt: at,
      })
      .where(eq(T.id, id))
      .run();
  } else if (body.action === "act") {
    if (!can(user, "work.use")) throw new HttpError(403, "forbidden", "Adding tasks needs Areas");
    if (r.status === "acted") throw new HttpError(409, "already_acted", "These steps are already tasks");
    const steps = list(r.stepsJson);
    const picked = [...new Set(body.steps ?? [])].filter((i) => i < steps.length).sort((a, b) => a - b);
    if (!picked.length) throw new HttpError(400, "no_steps", "Pick at least one step");
    const made = db.transaction((tx) => {
      let parentId = r.areaId && listItems(user.id).some((i) => i.id === r.areaId && !i.archived) ? r.areaId : null;
      if (parentId) ownedItem(user.id, parentId, tx);
      else parentId = ensureMiscellaneous(user.id, tx).id;
      const out: Acted[] = [];
      for (const i of picked) {
        const title = steps[i]!.slice(0, 200);
        const itemId = insertItem(tx, user.id, { parentId, kind: "thread", title, status: "ready", summary: `From an insight: ${r.title}` });
        event(tx, itemId, user.id, { kind: "created", to: "ready", reason: "From an insight" });
        const o: OpOut = {};
        recordOp(tx, user.id, itemId, "create", {}, o);
        out.push({ itemId, ...(o.op ? { opId: o.op.id } : {}) });
        created.push({ id: itemId, title });
      }
      tx.update(T)
        .set({ status: "acted", snoozeUntil: null, actedJson: JSON.stringify(out), decidedAt: at, updatedAt: at })
        .where(eq(T.id, id))
        .run();
      return out;
    });
    audit({ actor: user.id, action: "insight.act", source: "insights", sourceRecord: id, result: "ok", correlationId, detail: { items: made.length } });
  } else {
    // Undo: tasks Act made go back while untouched (the work undo rules decide), the insight waits again.
    for (const a of acted(r.actedJson)) {
      if (!a.opId) continue;
      try {
        undoOp(user, a.opId, correlationId, now);
      } catch {
        /* the task was changed since: it stays */
      }
    }
    db.update(T).set({ status: "open", snoozeUntil: null, actedJson: "[]", decidedAt: null, updatedAt: at }).where(eq(T.id, id)).run();
  }
  if (body.action !== "act") audit({ actor: user.id, action: `insight.${body.action}`, source: "insights", sourceRecord: id, result: "ok", correlationId });
  return { insight: toView(owned(user.id, id)), created };
}

// ---------------------------------------------------------------- the week

const DAY_LABEL = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Monday of the week a local date falls in. */
export function weekStart(date: string) {
  const back = (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(date, -back);
}

/** Kinds that are not tasks (they never finish). */
const NOT_TASKS = new Set(["area", "conversation", "note"]);

/**
 * The Insights page's week: done against added, finished by day, open by area, workouts, the nightly
 * check-ins and how the week's insights went. Read from Jarvis' own tables; nothing upstream, no model.
 */
export function insightWeek(user: CurrentUser, now = new Date()): InsightWeek {
  const tz = getPreferences().timezone;
  const day = localDate(now, tz);
  const start = weekStart(day);
  const local = (at: string | null | undefined) => (at ? localDate(new Date(at), tz) : null);
  const days = Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${start}T12:00:00Z`)) / 86_400_000) + 1;

  let byDay: InsightWeek["byDay"] = DAY_LABEL.map((label, i) => ({ date: addDays(start, i), label, done: null }));
  let flow: InsightWeek["flow"] = [];
  let openByArea: InsightWeek["openByArea"] = [];
  let done = 0;
  let added = 0;
  if (can(user, "work.use")) {
    const items = listItems(user.id).filter((i) => !NOT_TASKS.has(i.kind));
    const finishedOn = items.filter((i) => i.status === "settled").map((i) => local(i.completedAt));
    const createdOn = items.map((i) => local(i.createdAt));
    const between = (d: string | null, a: string, b: string) => !!d && d >= a && d <= b;
    byDay = byDay.map((d) => ({ ...d, done: d.date > day ? null : finishedOn.filter((x) => x === d.date).length }));
    flow = [3, 2, 1, 0].map((w) => {
      const a = addDays(start, -7 * w);
      const b = addDays(a, 6);
      return { start: a, done: finishedOn.filter((x) => between(x, a, b)).length, added: createdOn.filter((x) => between(x, a, b)).length };
    });
    done = flow.at(-1)!.done;
    added = flow.at(-1)!.added;
    const all = listItems(user.id);
    const byId = new Map(all.map((i) => [i.id, i]));
    const top = (id: string) => {
      let cur = byId.get(id);
      for (let n = 0; cur?.parentId && n < 100; n++) cur = byId.get(cur.parentId);
      return cur;
    };
    const counts = new Map<string, number>();
    for (const i of items) {
      if (isClosed(i.status)) continue;
      const a = top(i.id);
      if (a && a.kind === "area" && a.id !== i.id) counts.set(a.id, (counts.get(a.id) ?? 0) + 1);
    }
    openByArea = [...counts]
      .map(([id, open]) => ({ id, open, title: byId.get(id)!.title, color: byId.get(id)!.settings?.color ?? null }))
      .sort((a, b) => b.open - a.open || a.title.localeCompare(b.title))
      .slice(0, 8);
  }

  let workouts: InsightWeek["workouts"] = null;
  if (can(user, "workouts.use")) {
    const sessions = listWorkouts(user.id)
      .map((w) => w.session)
      .filter((s) => s.status === "completed" && s.date <= day);
    workouts = [3, 2, 1, 0].map((w) => {
      const a = addDays(start, -7 * w);
      const b = addDays(a, 6);
      return { start: a, sessions: sessions.filter((s) => s.date >= a && s.date <= b).length };
    });
  }

  const checkins = can(user, "daily_compass.use") ? recentJournal(day, 7).filter((j) => j.date >= start && j.date <= day) : [];

  const rows = getDb()
    .select({ status: T.status, date: T.date, decidedAt: T.decidedAt, snoozeUntil: T.snoozeUntil })
    .from(T)
    .where(eq(T.userId, user.id))
    .all();
  const inWeek = (d: string | null) => !!d && d >= start && d <= day;
  const insights = {
    raised: rows.filter((r) => inWeek(r.date)).length,
    acted: rows.filter((r) => r.status === "acted" && inWeek(local(r.decidedAt))).length,
    archived: rows.filter((r) => r.status === "archived" && inWeek(local(r.decidedAt))).length,
    open: rows.filter((r) => waiting(r, day)).length,
  };

  return {
    start,
    today: day,
    numbers: { done, added, workouts: workouts?.at(-1)?.sessions ?? 0, checkins: checkins.filter((c) => c.summary).length, days },
    byDay,
    flow,
    openByArea,
    workouts,
    checkins: [...checkins].sort((a, b) => (a.date < b.date ? -1 : 1)),
    insights,
  };
}
