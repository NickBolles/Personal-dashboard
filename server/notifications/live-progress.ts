import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { getSetting, setSetting } from "@/server/settings";
import { processSingleton } from "@/server/singleton";
import { detectSensitivity } from "@/server/ai/rules";
import { maskAccountNumbers } from "@/lib/ai-redact";
import { parseSteps, runProgress, runRef } from "@/lib/cw-runs";
import { taskChatHref } from "@/lib/task-threads";
import { sendFcmToUser } from "./fcm";

/**
 * Live task progress on the phone (docs/android.md "Live task progress"): while an agent run is open, the
 * Android app keeps one ongoing card per run (Android 16 Live Update with a segmented progress bar; One UI 8
 * shows it in the Now Bar). Atlas sends a silent FCM data message `run_progress` when the run's step or state
 * changes; the app replaces that run's card in place. It never goes through the notification outbox: it is a
 * view of state, not an alert, so it never buzzes (CW-5). Failures and decisions still interrupt through
 * cw-push. Tapping the card or Open task opens the task's chat in the web app.
 *
 * Sends are coalesced per run: at most one every MIN_GAP_MS, except a change of state or step, which goes at
 * once. `seq` lets the phone drop an update that arrives after a newer one.
 */
export const MIN_GAP_MS = 10_000;
const SETTING = (userId: string) => `live_progress:${userId}`;

/** tasks (default) = a card per task run, not per sub-agent it delegates to; all = sub-agents too; off = none. */
export const LIVE_PROGRESS_MODES = ["tasks", "all", "off"] as const;
export type LiveProgressMode = (typeof LIVE_PROGRESS_MODES)[number];
export type LiveProgressSettings = { mode: LiveProgressMode };
export function liveProgressSettings(userId: string): LiveProgressSettings {
  const mode = getSetting<Partial<LiveProgressSettings>>(SETTING(userId))?.mode;
  return { mode: mode && (LIVE_PROGRESS_MODES as readonly string[]).includes(mode) ? mode : "tasks" };
}
export function setLiveProgress(userId: string, mode: LiveProgressMode) {
  setSetting(SETTING(userId), { mode });
  return liveProgressSettings(userId);
}
/** Whether this run gets a live card under the owner's setting. */
export function wantsLiveCard(run: { userId: string; parentRunId: string | null }) {
  const { mode } = liveProgressSettings(run.userId);
  return mode === "all" || (mode === "tasks" && !run.parentRunId);
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** Leaves Atlas (push service): credential-like text is never sent, account numbers are masked. */
function safe(text: string, fallback: string, n: number) {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t) return fallback;
  if (detectSensitivity(t) === "credentials") return fallback;
  return clip(maskAccountNumbers(t), n);
}

type RunRow = typeof schema.agentRuns.$inferSelect;

/** The card's steps: the run's own, else the task's plan, else the run's pipeline stages. */
function withTaskPlan<R extends { stepsJson?: string | null; pipelineJson?: string | null }>(run: R, taskSteps: string | null): R {
  return !parseSteps(run.stepsJson).length && parseSteps(taskSteps).length ? { ...run, stepsJson: taskSteps, pipelineJson: null } : run;
}

function taskPlanOf(itemId: string): string | null {
  return getDb().select({ s: schema.workItems.stepsJson }).from(schema.workItems).where(eq(schema.workItems.id, itemId)).get()?.s ?? null;
}

/** The data message the app understands (all values strings, as FCM requires). Exported for tests. */
export function liveProgressData(
  run: RunRow,
  taskTitle: string | null,
  latest: string | null,
  seq: number,
  /** the task's own step plan (work_items.steps_json), used when the run has no steps of its own */
  taskSteps: string | null = null,
): Record<string, string> {
  const p = runProgress(withTaskPlan(run, taskSteps), latest);
  const ref = runRef(run.seq);
  const state = run.state === "interrupted" ? "failed" : run.state;
  const fallbackText = state === "waiting" ? "Needs you" : state === "done" ? "Done" : "Working";
  return {
    type: "run_progress",
    runId: run.id,
    ...(ref ? { ref } : {}),
    itemId: run.itemId,
    title: safe(taskTitle ?? run.title, "Atlas task", 120),
    // running | waiting | done | failed
    state,
    step: String(p.step),
    steps: String(p.total),
    text: safe(state === "done" && run.summary ? run.summary : p.text, fallbackText, 160),
    segments: p.segments.join(""),
    url: taskChatHref(run.itemId, ref ?? run.id),
    seq: String(seq),
  };
}

type Pending = { lastSentAt: number; lastKey: string | null; timer: NodeJS.Timeout | null; seq: number };
const runs = () => processSingleton<Map<string, Pending>>("live_progress_runs", () => new Map());

function latestProgress(runId: string) {
  const E = schema.runEvents;
  return (
    getDb()
      .select({ summary: E.summary })
      .from(E)
      .where(and(eq(E.runId, runId), eq(E.type, "progress")))
      .orderBy(desc(E.createdAt))
      .limit(1)
      .get()?.summary ?? null
  );
}

async function sendNow(runId: string, p: Pending) {
  const db = getDb();
  const run = db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, runId)).get();
  if (!run || !wantsLiveCard(run)) return;
  const item = db
    .select({ title: schema.workItems.title, stepsJson: schema.workItems.stepsJson })
    .from(schema.workItems)
    .where(eq(schema.workItems.id, run.itemId))
    .get();
  p.seq = Math.max(p.seq + 1, Date.now());
  const data = liveProgressData(run, item?.title ?? null, latestProgress(run.id), p.seq, item?.stepsJson ?? null);
  p.lastKey = `${data.state}:${data.step}:${data.steps}`;
  p.lastSentAt = Date.now();
  // A card that changes state (needs you, done) goes high so it isn't held back by Doze; step ticks go normal.
  const terminal = data.state === "done" || data.state === "failed";
  await sendFcmToUser(run.userId, data, { urgency: data.state === "running" ? "normal" : "high" }).catch(() => undefined);
  if (terminal) runs().delete(runId);
}

/**
 * Call after a run's state, steps, pipeline or progress changed (outside the write transaction). Never throws,
 * never blocks: the send happens on the next tick, or after the gap when only the words changed.
 */
export function noteRunProgress(runId: string, now = Date.now()) {
  try {
    const db = getDb();
    const run = db
      .select({
        state: schema.agentRuns.state,
        itemId: schema.agentRuns.itemId,
        stepsJson: schema.agentRuns.stepsJson,
        pipelineJson: schema.agentRuns.pipelineJson,
        summary: schema.agentRuns.summary,
      })
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.id, runId))
      .get();
    if (!run) return;
    const map = runs();
    const p = map.get(runId) ?? { lastSentAt: 0, lastKey: null, timer: null, seq: 0 };
    map.set(runId, p);
    const pr = runProgress(withTaskPlan(run, taskPlanOf(run.itemId)));
    const state = run.state === "interrupted" ? "failed" : run.state;
    const key = `${state}:${pr.step}:${pr.total}`;
    const wait = key !== p.lastKey ? 0 : Math.max(0, p.lastSentAt + MIN_GAP_MS - now);
    if (p.timer) {
      if (wait > 0) return; // a send is already queued; it reads the latest row
      clearTimeout(p.timer);
    }
    p.timer = setTimeout(() => {
      p.timer = null;
      void sendNow(runId, p);
    }, wait);
    p.timer.unref?.();
  } catch (e) {
    console.warn("[jarvis] live progress failed", (e as Error).message.slice(0, 200));
  }
}

/** A task's plan changed: move the live card of every open top-level run on it. Never throws. */
export function noteItemProgress(itemId: string) {
  try {
    const R = schema.agentRuns;
    const open = getDb()
      .select({ id: R.id, state: R.state, parentRunId: R.parentRunId })
      .from(R)
      .where(eq(R.itemId, itemId))
      .all()
      .filter((r) => !r.parentRunId && (r.state === "running" || r.state === "waiting"));
    for (const r of open) noteRunProgress(r.id);
  } catch {
    // best effort: the next run update sends the card anyway
  }
}
