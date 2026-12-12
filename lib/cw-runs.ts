/**
 * CW-2/CW-4 run tracking: R-n display ids, pipeline chips, locks and structured run
 * events (folded completion notices). Client-safe; persistence in server/work/run-events.ts.
 */
import { z } from "zod";

export const RUN_REF = /^R-([1-9]\d{0,8})$/;
export const runRef = (seq: number | null | undefined) => (seq ? `R-${seq}` : null);
export function parseRunRef(ref: string): number | null {
  const m = RUN_REF.exec(ref.trim());
  return m ? Number(m[1]) : null;
}

export const PIPELINE_STAGES = ["build", "ci", "review", "merge", "deploy", "live"] as const;
export const PIPELINE_STATES = ["pending", "running", "ok", "failed", "skipped"] as const;
export const pipelineSchema = z
  .array(
    z
      .object({
        stage: z.enum(PIPELINE_STAGES),
        state: z.enum(PIPELINE_STATES),
        label: z.string().trim().max(80).optional(),
        url: z.string().trim().max(500).optional(),
      })
      .strict(),
  )
  .max(PIPELINE_STAGES.length);
export type Pipeline = z.infer<typeof pipelineSchema>;

/**
 * A run's plan as the agent sees it (live progress on the phone, docs/android.md "Live task progress"):
 * up to 20 short steps, each pending | running | done | skipped | failed. The current step is the first
 * running one, else the first pending one. Set with jarvis_run_start / jarvis_run_update `steps`, or
 * `payload.steps` on a progress event.
 */
export const RUN_STEP_STATES = ["pending", "running", "done", "skipped", "failed"] as const;
export type RunStepState = (typeof RUN_STEP_STATES)[number];
export const RUN_STEPS_MAX = 20;
export const runStepsSchema = z.array(z.object({ title: z.string().trim().min(1).max(120), state: z.enum(RUN_STEP_STATES) }).strict()).max(RUN_STEPS_MAX);
export type RunSteps = z.infer<typeof runStepsSchema>;

export function parseSteps(raw: string | null | undefined): RunSteps {
  if (!raw) return [];
  try {
    const r = runStepsSchema.safeParse(JSON.parse(raw));
    return r.success ? r.data : [];
  } catch {
    return [];
  }
}

/** Segment states the phone draws, one per step (or pipeline stage): d = done/skipped, r = current, p = pending, f = failed. */
export type ProgressSegment = "d" | "r" | "p" | "f";
export type RunProgress = {
  /** 1-based current step; 0 with `total` 0 = no plan (the phone shows a moving bar) */
  step: number;
  total: number;
  /** the current step's words, else the latest progress line */
  text: string;
  segments: ProgressSegment[];
};

/**
 * Where a run stands, for the live card: its own steps, else its pipeline stages (build → live), else no
 * plan and the latest progress line. A finished run reads as every step done.
 */
export function runProgress(
  run: { state: string; stepsJson?: string | null; pipelineJson?: string | null; summary?: string | null },
  latest?: string | null,
): RunProgress {
  const items = runStepItems(run);
  const fallback = (latest ?? run.summary ?? "").replace(/\s+/g, " ").trim();
  const { steps: _steps, ...p } = progressOfSteps(items, run.state === "done", fallback);
  return p;
}

/** One step (or pipeline stage) as drawn: its words and its segment state. */
export type ProgressStep = { title: string; seg: ProgressSegment };

export const segOfStep = (state: RunStepState): ProgressSegment =>
  state === "done" || state === "skipped" ? "d" : state === "failed" ? "f" : state === "running" ? "r" : "p";

/** A run's steps, else its pipeline stages (build → live). */
export function runStepItems(run: { stepsJson?: string | null; pipelineJson?: string | null }): ProgressStep[] {
  return stepItems(parseSteps(run.stepsJson), parsePipeline(run.pipelineJson));
}

/** Steps when there are any, else pipeline stages. */
export function stepItems(steps: RunSteps, pipeline: Pipeline): ProgressStep[] {
  return steps.length
    ? steps.map((s) => ({ title: s.title, seg: segOfStep(s.state) }))
    : pipeline.map((p) => ({
        title: p.label ?? STAGE_LABEL[p.stage],
        seg: p.state === "ok" || p.state === "skipped" ? "d" : p.state === "failed" ? "f" : p.state === "running" ? "r" : "p",
      }));
}

/**
 * Where a list of steps stands: the current step is the first running one, else the first pending or failed one,
 * else the last; a pending current step is drawn as current. `finished` reads every step as done.
 */
export function progressOfSteps(items: ProgressStep[], finished: boolean, fallback = ""): RunProgress & { steps: ProgressStep[] } {
  if (!items.length) return { step: 0, total: 0, text: fallback, segments: [], steps: [] };
  if (finished) {
    const steps = items.map((i) => ({ ...i, seg: "d" as const }));
    return { step: items.length, total: items.length, text: fallback || items[items.length - 1]!.title, segments: steps.map(() => "d"), steps };
  }
  let cur = items.findIndex((i) => i.seg === "r");
  if (cur < 0) cur = items.findIndex((i) => i.seg === "p" || i.seg === "f");
  if (cur < 0) cur = items.length - 1;
  const steps = items.map((i, n) => (n === cur && i.seg === "p" ? { ...i, seg: "r" as const } : i));
  return { step: cur + 1, total: items.length, text: items[cur]!.title, segments: steps.map((i) => i.seg), steps };
}

const STAGE_LABEL: Record<(typeof PIPELINE_STAGES)[number], string> = {
  build: "Build",
  ci: "Checks",
  review: "Review",
  merge: "Merge",
  deploy: "Deploy",
  live: "Live",
};

export const lockSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    holder: z.string().trim().max(120).optional(),
    since: z.string().datetime({ offset: true }).optional(),
    /** holds = this run has it; waits = blocked on it */
    mode: z.enum(["holds", "waits"]).optional(),
  })
  .strict();
export type RunLock = z.infer<typeof lockSchema>;

/**
 * Event types. `notice` = a folded process/delegation completion notice (CW-4: never its
 * own chat message); the others mirror R9 of the design.
 */
export const RUN_EVENT_TYPES = [
  "progress",
  "notice",
  "lock.acquired",
  "lock.released",
  "ci",
  "release.staged",
  "release.live",
  "started",
  "done",
  "failed",
  "interrupted",
  "resumed",
  /** the task's agent asked the agent that started the task (docs/duet.md); written by jarvis_ask_requester */
  "question",
  /** that agent's answer, delivered into the task chat; written by jarvis_answer_question */
  "answer",
] as const;
export type RunEventType = (typeof RUN_EVENT_TYPES)[number];
/** Types only Atlas writes (run_start / run_update / ask_requester / answer_question); agents send the rest via jarvis_run_event. */
export const SYSTEM_RUN_EVENTS: readonly RunEventType[] = ["started", "done", "failed", "interrupted", "resumed", "question", "answer"];

/**
 * The key moments of a task (task threads D4): started, found, made, asked, decided, blocked, handed off, resumed,
 * stopped, failed, done. Each is one line under 140 characters. An agent reports the four it can know itself
 * (found, made, blocked, handed off) as `moment` on a `progress` event; Atlas writes the rest from what happens
 * (a run starting, a question, an answer, a stop, an end).
 */
export const AGENT_MOMENTS = ["found", "made", "blocked", "handed_off"] as const;
export type AgentMoment = (typeof AGENT_MOMENTS)[number];
export const MOMENT_MAX = 140;
export const momentOfPayload = (payload: Record<string, unknown> | null | undefined): AgentMoment | null =>
  typeof payload?.moment === "string" && (AGENT_MOMENTS as readonly string[]).includes(payload.moment) ? (payload.moment as AgentMoment) : null;

export type RunEvent = {
  id: string;
  runId: string;
  runRef: string | null;
  type: RunEventType;
  summary: string;
  payload: Record<string, unknown>;
  via: string | null;
  at: string;
};

export function parsePipeline(raw: string | null | undefined): Pipeline {
  if (!raw) return [];
  try {
    const r = pipelineSchema.safeParse(JSON.parse(raw));
    return r.success ? r.data : [];
  } catch {
    return [];
  }
}
export function parseLock(raw: string | null | undefined): RunLock | null {
  if (!raw) return null;
  try {
    const r = lockSchema.safeParse(JSON.parse(raw));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

/** Owner surfaces with a "last looked" marker. */
export const LOOK_SURFACES = ["chat", "needs", "running", "changes", "context"] as const;
export type LookSurface = (typeof LOOK_SURFACES)[number];
