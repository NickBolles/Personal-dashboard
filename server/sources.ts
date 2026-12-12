import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import {
  ACTION_SOURCES,
  SOURCE_LABELS,
  type ActionSource,
  type AdapterSource,
  type AttentionSummary,
  type CalendarEvent,
  type HomePayload,
  type SourceStatus,
} from "@/lib/contracts";
import { ATTENTION_VERSION } from "@/lib/attention";
import { mergeCalendarEvents } from "@/lib/calendar-merge";
import { iso, localDate, startOfLocalDay, addDays } from "@/lib/time";
import { getDb, schema } from "@/server/db";
import { getPreferences } from "@/server/settings";
import { boundedAll } from "@/server/http/fetch";
import { UpstreamError } from "@/server/http/errors";
import { BUDGET, selectAttention, type Attention } from "@/server/ranking/attention";
import { buildAssists } from "@/server/ranking/assists";
import { demotedActions, loadTuning } from "@/server/home-tuning";
import { ADAPTERS } from "@/integrations";
import { isConfigured, resolveIntegration } from "@/integrations/store";
import type { AdapterContext, SourceData } from "@/integrations/types";
import { can, type Capable } from "@/server/access";
import { workHomeActionsFor } from "@/server/work/home";
import { moduleForSource, sourceCapability } from "@/lib/modules";
import { recordCompletions } from "@/server/skylight-completions";

type Viewer = Capable & { id: string };

export const SOURCE_TIMEOUT_MS = Number(process.env.JARVIS_SOURCE_TIMEOUT_MS ?? 6000);

export function adapterContext(now = new Date()): AdapterContext {
  const timezone = getPreferences().timezone;
  const today = localDate(now, timezone);
  const tomorrow = addDays(today, 1);
  return { now, timezone, today, endOfToday: startOfLocalDay(tomorrow, timezone) };
}

type SourceResult = { status: SourceStatus; data?: SourceData };

function snapshotRow(source: ActionSource) {
  return getDb().select().from(schema.sourceSnapshots).where(eq(schema.sourceSnapshots.source, source)).get();
}

function withTimeout<T>(p: Promise<T>, ms: number, source: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new UpstreamError(source, "timeout", `${source} did not respond in ${ms / 1000}s`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

function notConfigured(source: ActionSource): SourceResult | undefined {
  const r = resolveIntegration(source);
  if (!r.enabled) {
    return { status: { source, label: SOURCE_LABELS[source], state: rowExists(source) ? "disabled" : "unconfigured" } };
  }
  if (!isConfigured(source)) return { status: { source, label: SOURCE_LABELS[source], state: "unconfigured" } };
  return undefined;
}

function rowExists(source: ActionSource) {
  return Boolean(getDb().select({ k: schema.integrations.kind }).from(schema.integrations).where(eq(schema.integrations.kind, source)).get());
}

export function cachedSource(source: ActionSource, now = new Date()): SourceResult {
  const nc = notConfigured(source);
  if (nc) return nc;
  const row = snapshotRow(source);
  if (!row) return { status: { source, label: SOURCE_LABELS[source], state: "refreshing" } };
  const data = row.payload ? (JSON.parse(row.payload) as SourceData) : undefined;
  const stale = row.staleAfter ? new Date(row.staleAfter) < now : true;
  const state = row.state === "ok" ? (stale ? "stale" : "ok") : (row.state as SourceStatus["state"]);
  return {
    status: {
      source,
      label: SOURCE_LABELS[source],
      state,
      fetchedAt: row.fetchedAt ?? undefined,
      staleAfter: row.staleAfter ?? undefined,
      error: row.error ?? undefined,
      fromCache: true,
    },
    data,
  };
}

/** Fetch one source live; on failure fall back to the last-known snapshot with an honest state. */
export async function refreshSource(source: AdapterSource, ctx = adapterContext()): Promise<SourceResult> {
  const nc = notConfigured(source);
  if (nc) return nc;
  const adapter = ADAPTERS[source];
  const now = new Date().toISOString();
  try {
    let data = await withTimeout(adapter.fetch(ctx), SOURCE_TIMEOUT_MS, SOURCE_LABELS[source]);
    // Skylight completions: first-seen time + history for Activity/trend (the snapshot is replaced below).
    if (source === "skylight") data = recordCompletions(data, snapshotRow(source)?.payload, ctx.today);
    // Cached upstream answers (e.g. via Hermes) carry their own read time; freshness follows it.
    const fetchedAt = data.asOf ?? now;
    const staleAfter = data.staleAfter ?? iso(new Date(fetchedAt).getTime() + adapter.staleAfterMs);
    if (data.asOf) data.actions = data.actions.map((a) => ({ ...a, fetchedAt, staleAfter }));
    const values = {
      source,
      state: "ok",
      fetchedAt,
      staleAfter,
      error: null,
      payload: JSON.stringify(data),
      consecutiveFailures: 0,
      firstFailureAt: null,
      updatedAt: now,
    };
    getDb().insert(schema.sourceSnapshots).values(values).onConflictDoUpdate({ target: schema.sourceSnapshots.source, set: values }).run();
    const state = new Date(staleAfter) < ctx.now ? "stale" : "ok";
    return { status: { source, label: SOURCE_LABELS[source], state, fetchedAt, staleAfter }, data };
  } catch (err) {
    const unauthorized = err instanceof UpstreamError && err.kind === "unauthorized";
    const message = err instanceof UpstreamError ? err.message : `Unexpected error: ${(err as Error).message}`;
    if (!(err instanceof UpstreamError)) console.error(`[jarvis] ${source} adapter error`, err);
    const prev = snapshotRow(source);
    const values = {
      source,
      state: unauthorized ? "unauthorized" : "error",
      fetchedAt: prev?.fetchedAt ?? null,
      staleAfter: prev?.staleAfter ?? null,
      error: message,
      payload: prev?.payload ?? null,
      consecutiveFailures: (prev?.consecutiveFailures ?? 0) + 1,
      firstFailureAt: prev?.firstFailureAt ?? now,
      updatedAt: now,
    };
    getDb().insert(schema.sourceSnapshots).values(values).onConflictDoUpdate({ target: schema.sourceSnapshots.source, set: values }).run();
    return {
      status: {
        source,
        label: SOURCE_LABELS[source],
        state: values.state as SourceStatus["state"],
        fetchedAt: values.fetchedAt ?? undefined,
        staleAfter: values.staleAfter ?? undefined,
        error: message,
        fromCache: Boolean(prev?.payload),
      },
      data: prev?.payload ? (JSON.parse(prev.payload) as SourceData) : undefined,
    };
  }
}

export function failureInfo(source: ActionSource) {
  const row = snapshotRow(source);
  return row ? { consecutiveFailures: row.consecutiveFailures, firstFailureAt: row.firstFailureAt, state: row.state, error: row.error } : undefined;
}

/** Can this person see anything from `source` (its page, calendar or cards)? */
export function sourceVisible(user: Capable, source: ActionSource) {
  const m = moduleForSource(source);
  return m ? m.capabilities.some((c) => can(user, c.id)) : can(user, "admin");
}

/**
 * Whether this person may see one action from `source` today, by the same tests `scopeResult` applies to
 * live data. For a reference to an action that is no longer in the Home selection (the brief's history):
 * the selection is already scoped, but a stored reference is not.
 */
export function actionVisible(user: Viewer, source: ActionSource, sourceId: string): boolean {
  if (source === "work") return can(user, "work.use");
  if (!sourceVisible(user, source) || !can(user, sourceCapability(source))) return false;
  if (source !== "hermes") return true;
  // Hermes approvals belong to whoever started the run.
  return Boolean(
    getDb()
      .select({ runId: schema.runs.runId })
      .from(schema.runs)
      .where(and(eq(schema.runs.userId, user.id), eq(schema.runs.runId, sourceId)))
      .get(),
  );
}

/**
 * What of a source's data this person may see. Home Assistant splits: the
 * household calendar is for everyone with it; doors, alerts and health need
 * home_assistant.view. Hermes approvals belong to whoever started the run.
 */
export function scopeResult(user: Viewer, r: SourceResult): SourceResult | undefined {
  const source = r.status.source;
  if (!sourceVisible(user, source)) return undefined;
  if (!r.data) return r;
  let data = r.data;
  if (!can(user, sourceCapability(source))) data = { ...data, actions: [], homeExceptions: [], compass: undefined, extra: undefined };
  if (source === "home_assistant" && !can(user, "home_assistant.calendar")) data = { ...data, events: [] };
  if (source === "hermes" && data.actions.length) {
    const mine = new Set(
      getDb()
        .select({ runId: schema.runs.runId })
        .from(schema.runs)
        .where(
          and(
            eq(schema.runs.userId, user.id),
            inArray(
              schema.runs.runId,
              data.actions.map((a) => a.sourceId),
            ),
          ),
        )
        .all()
        .map((x) => x.runId),
    );
    data = { ...data, actions: data.actions.filter((a) => mine.has(a.sourceId)) };
  }
  return { ...r, data };
}

/**
 * Today's Daily Compass focus as far as Atlas honestly knows it. Undefined for
 * people who don't use Daily Compass (it's private) or when it isn't set up.
 */
export function compassFocus(r: SourceResult | undefined, ctx: AdapterContext): AttentionSummary["compass"] {
  if (!r || ["unconfigured", "disabled"].includes(r.status.state)) return undefined;
  const c = r.data?.compass;
  if (!c) return { state: "unavailable", focus: [] };
  const asOf = c.asOf ?? r.status.fetchedAt;
  if (c.date !== ctx.today) return { state: "outdated", focus: [], asOf };
  const stale = r.status.state !== "ok" || undefined;
  if (!c.priorities?.length) return { state: "no_focus", focus: [], asOf, stale };
  return { state: "focus", focus: c.priorities.slice(0, 5), asOf, stale };
}

export function nextEvent(events: CalendarEvent[], ctx: AdapterContext): CalendarEvent | undefined {
  return events
    .filter((e) => (e.allDay ? e.startsAt >= ctx.today : new Date(e.endsAt ?? e.startsAt) >= ctx.now))
    .sort((a, b) => {
      const as = a.allDay ? startOfLocalDay(a.startsAt, ctx.timezone).getTime() : new Date(a.startsAt).getTime();
      const bs = b.allDay ? startOfLocalDay(b.startsAt, ctx.timezone).getTime() : new Date(b.startsAt).getTime();
      return as - bs;
    })[0];
}

/**
 * Skylight reads every member over ±7 days (the Skylight page filters at view time); Home keeps
 * the "whose tasks" prefs and only today's completions (`extra.homeHidden`, direct mode).
 */
export function homeScopedSkylight(r: SourceResult): SourceResult {
  const hidden = r.data?.extra?.homeHidden;
  if (!r.data || !Array.isArray(hidden) || !hidden.length) return r;
  const drop = new Set(hidden as string[]);
  return { ...r, data: { ...r.data, actions: r.data.actions.filter((a) => !drop.has(a.id)) } };
}

export async function collectSources(opts: { live: boolean; sources?: AdapterSource[] } = { live: true }) {
  const ctx = adapterContext();
  const list = opts.sources ?? ACTION_SOURCES;
  const results = opts.live
    ? (
        await boundedAll(
          list.map((s) => () => refreshSource(s, ctx)),
          4,
        )
      ).map((r, i) => (r.status === "fulfilled" ? r.value : cachedSource(list[i]!)))
    : list.map((s) => cachedSource(s, ctx.now));
  return { ctx, results };
}

/**
 * Home for one person: only the modules they can see, ranked within the
 * attention budget (server/ranking/attention.ts) with their own pins, snoozes,
 * Daily Compass focus and feedback. `attention` holds every bucket in full for
 * paging and search; the payload carries the budgeted preview.
 */
export async function homeSelection(user: Viewer, opts: { live: boolean }): Promise<{ payload: HomePayload; attention: Attention }> {
  const visible = ACTION_SOURCES.filter((s) => sourceVisible(user, s));
  const collected = await collectSources({ live: opts.live, sources: visible });
  const ctx = collected.ctx;
  const results = collected.results
    .map((r) => scopeResult(user, r)!)
    .filter(Boolean)
    .map((r) => (r.status.source === "skylight" ? homeScopedSkylight(r) : r));
  // Work is Atlas' own per-person data: computed here (local, no fetch) for people with work.use.
  const all = [...results.flatMap((r) => r.data?.actions ?? []), ...(can(user, "work.use") ? workHomeActionsFor(user.id, ctx) : [])];
  const byKey = Object.fromEntries(results.map((r) => [r.status.source, r])) as Record<ActionSource, SourceResult>;
  const events = mergeCalendarEvents(byKey.skylight?.data?.events, byKey.home_assistant?.data?.events);
  const compass = byKey.daily_compass?.data?.compass;
  const focus = compassFocus(byKey.daily_compass, ctx);

  const tuning = loadTuning(user.id, ctx.now);
  const attention = selectAttention({
    actions: all,
    now: ctx.now,
    timezone: ctx.timezone,
    snoozed: tuning.snoozed,
    acknowledged: tuning.acknowledged,
    pinned: tuning.pinned,
    focus: focus?.state === "focus" ? focus.focus : undefined,
    weights: tuning.weights,
    demoted: demotedActions(all, tuning.muted),
  });
  const assists = buildAssists({
    now: ctx.now,
    timezone: ctx.timezone,
    overdue: attention.overdue.filter((a) => a.rank?.tier !== "critical"),
    events,
    milestones: tuning.milestones,
    canChat: can(user, "hermes.chat"),
    canReschedule: can(user, "todos.edit"),
    snoozed: tuning.snoozed,
    muted: tuning.muted,
    weights: tuning.weights,
  });

  const payload: HomePayload = {
    generatedAt: iso(ctx.now),
    now: attention.now,
    later: {
      laterToday: attention.today,
      upcoming: attention.upcoming.slice(0, BUDGET.upcoming),
      waitingOn: attention.waiting,
      recentlyCompleted: attention.completed,
    },
    glance: {
      nextEvent: nextEvent(events, ctx),
      compass: compass
        ? { date: compass.date, completed: compass.completed, inWindow: compass.inWindow, windowLabel: `${compass.windowStart}–${compass.windowEnd}` }
        : undefined,
      homeExceptions: (byKey.home_assistant?.data?.homeExceptions ?? []).filter((e) => e.severity !== "info" || e.state === "unavailable"),
    },
    sources: results.map((r) => r.status),
    attention: {
      version: ATTENTION_VERSION,
      budget: BUDGET,
      totals: attention.totals,
      overBudget: attention.overBudget,
      ...(focus ? { compass: focus } : {}),
    },
    assists,
  };
  return { payload, attention };
}

export async function getHome(user: Viewer, opts: { live: boolean }): Promise<HomePayload> {
  return (await homeSelection(user, opts)).payload;
}

export function setActionPref(userId: string, actionId: string, patch: { pinned?: boolean; hiddenUntil?: string | null; acknowledgedUntil?: string | null }) {
  getDb()
    .insert(schema.actionPrefs)
    .values({ userId, actionId, pinned: patch.pinned ?? false, hiddenUntil: patch.hiddenUntil ?? null, acknowledgedUntil: patch.acknowledgedUntil ?? null })
    .onConflictDoUpdate({
      target: [schema.actionPrefs.userId, schema.actionPrefs.actionId],
      set: { ...patch, updatedAt: new Date().toISOString() },
    })
    .run();
}
