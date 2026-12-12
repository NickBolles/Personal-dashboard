/**
 * Step progress of a task or a project (docs/work.md "Steps"), the same picture the phone's live card draws:
 * "Step 3 of 7", the current step's words and one segment per step (d done, r current, p to do, f failed).
 *
 * - A task's own plan (work_items.steps_json, set by you on the task page or by an agent with jarvis_update_item)
 *   comes first. A settled task reads as every step done.
 * - Else the run that decides the task (waiting, then running or interrupted, then the newest) with its steps or
 *   its pipeline stages.
 * - A project's progress is its tasks, one segment each.
 */
import { progressOfSteps, stepItems, type Pipeline, type ProgressStep, type RunSteps } from "@/lib/cw-runs";
import type { TaskState } from "@/lib/task-state";
import { isClosed } from "@/lib/work";

export type ItemProgress = {
  /** plan: the task's own steps; run: its deciding run's steps or stages; tasks: a project's tasks */
  source: "plan" | "run" | "tasks";
  /** 1-based current step (tasks: how many are done) */
  step: number;
  total: number;
  done: number;
  /** the current step's words */
  text: string;
  steps: ProgressStep[];
  /** source run: the run's R-n, when known */
  runRef?: string | null;
};

export type ProgressRun = {
  ref?: string | null;
  state: string;
  parentRunId?: string | null;
  updatedAt: string;
  steps?: RunSteps;
  pipeline?: Pipeline;
};

const doneCount = (steps: readonly ProgressStep[]) => steps.filter((s) => s.seg === "d").length;

/** The run whose state decides a task: one waiting on you, else one running or interrupted, else the newest. */
export function decidingRun<R extends ProgressRun>(runs: readonly R[]): R | undefined {
  const top = runs.filter((r) => !r.parentRunId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return top.find((r) => r.state === "waiting") ?? top.find((r) => r.state === "running" || r.state === "interrupted") ?? top[0];
}

export function taskProgress(item: { status: string; steps?: RunSteps }, runs: readonly ProgressRun[]): ItemProgress | null {
  const plan = item.steps ?? [];
  if (plan.length) {
    const p = progressOfSteps(stepItems(plan, []), isClosed(item.status));
    return { source: "plan", step: p.step, total: p.total, done: doneCount(p.steps), text: p.text, steps: p.steps };
  }
  const run = decidingRun(runs);
  if (!run) return null;
  const p = progressOfSteps(stepItems(run.steps ?? [], run.pipeline ?? []), run.state === "done");
  if (!p.total) return null;
  return { source: "run", step: p.step, total: p.total, done: doneCount(p.steps), text: p.text, steps: p.steps, runRef: run.ref ?? null };
}

const TASK_SEG: Record<TaskState, ProgressStep["seg"]> = {
  done: "d",
  failed: "f",
  needs: "r",
  stalled: "r",
  working: "r",
  review: "r",
  idle: "p",
};

/** A project's tasks as steps, in the order given (done first reads best: callers sort). */
export function projectProgress(tasks: readonly { title: string; state: TaskState }[]): ItemProgress | null {
  if (!tasks.length) return null;
  const steps = tasks.map((t) => ({ title: t.title, seg: TASK_SEG[t.state] }));
  const done = doneCount(steps);
  const current = steps.find((s) => s.seg === "r") ?? steps.find((s) => s.seg !== "d");
  return { source: "tasks", step: done, total: steps.length, done, text: current?.title ?? "", steps };
}

/** "Step 3 of 7" for a plan or run, "4 of 9 tasks done" for a project. */
export function progressLabel(p: ItemProgress): string {
  if (p.source === "tasks") return `${p.done} of ${p.total} ${p.total === 1 ? "task" : "tasks"} done`;
  if (p.done === p.total) return `All ${p.total} steps done`;
  return `Step ${p.step} of ${p.total}`;
}
