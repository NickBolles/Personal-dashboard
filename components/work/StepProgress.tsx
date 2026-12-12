"use client";

/**
 * Step progress on a task's or project's page (docs/work.md "Steps"): the label ("Step 3 of 7"), one segment per
 * step and, for a task, its steps. The phone's live card draws the same steps from the same data.
 *
 * A task's own plan is edited in place: tick a step, add one, take one out. Each change saves the whole list (the
 * server keeps at most 20). A run's steps are read-only here: the agent reports them.
 */
import { useState, type FormEvent } from "react";
import { Button, Checkbox, Input, KSpinner, StateDot, cx } from "@/components/ui";
import { RUN_STEPS_MAX, type ProgressStep, type RunStepState, type RunSteps } from "@/lib/cw-runs";
import { progressLabel, type ItemProgress } from "@/lib/item-progress";
import "./step-progress.css";

const SEG_WORD: Record<ProgressStep["seg"], string> = { d: "done", r: "current", p: "to do", f: "failed" };

/** The segmented bar alone: one segment per step, in order. */
export function StepBar({ progress, className }: { progress: ItemProgress; className?: string }) {
  const label = progressLabel(progress);
  return (
    <div
      className={cx("sp-bar", className)}
      role="progressbar"
      aria-label={progress.source === "tasks" ? "Tasks done" : "Steps done"}
      aria-valuemin={0}
      aria-valuemax={progress.total}
      aria-valuenow={progress.done}
      aria-valuetext={label}
      data-testid="step-bar"
    >
      {progress.steps.map((s, i) => (
        <span key={i} className="sp-seg" data-seg={s.seg} title={`${s.title} (${SEG_WORD[s.seg]})`} />
      ))}
    </div>
  );
}

function StepMark({ seg }: { seg: ProgressStep["seg"] }) {
  if (seg === "d") return <StateDot state="done" />;
  if (seg === "r") return <KSpinner />;
  if (seg === "f") return <StateDot state="failed" />;
  return <span className="ip-step-ring" />;
}

/** A step tick moves it between done and to do; a running or failed step ticks to done. */
function ticked(steps: RunSteps, i: number, on: boolean): RunSteps {
  return steps.map((s, j) => (j === i ? { ...s, state: (on ? "done" : "pending") as RunStepState } : s));
}

/**
 * The Steps section of a task's Overview. `steps` is the task's own plan (edited here when `onChange` is given);
 * `progress` is what the server worked out, used when the task has no plan of its own (its run's steps).
 */
export function TaskSteps({
  steps,
  progress,
  onChange,
  busy,
  adding,
  onAddingDone,
}: {
  steps: RunSteps;
  progress: ItemProgress | null;
  onChange?: (steps: RunSteps) => void;
  busy?: boolean;
  /** Open with the "Add a step" field focused (the Overview's "Steps" add chip). */
  adding?: boolean;
  onAddingDone?: () => void;
}) {
  const [draft, setDraft] = useState("");
  const shown = progress;
  if (!shown && !adding) return null;
  const own = shown?.source === "plan" || !!adding;
  const canEdit = own && !!onChange;
  const add = (e: FormEvent) => {
    e.preventDefault();
    const title = draft.trim().slice(0, 120);
    if (!title || !onChange || steps.length >= RUN_STEPS_MAX) return;
    onChange([...steps, { title, state: "pending" }]);
    setDraft("");
  };
  return (
    <section className="ip-sec sp" aria-labelledby="ip-steps-h" data-testid="task-steps" data-source={shown?.source}>
      <h3 id="ip-steps-h" className="ip-label">
        Steps {shown ? <span className="ip-count">· {progressLabel(shown)}</span> : null}
        {shown?.source === "run" && shown.runRef ? <span className="ip-count"> · from {shown.runRef}</span> : null}
      </h3>
      {shown ? <StepBar progress={shown} /> : null}
      {shown && shown.text && shown.done < shown.total ? (
        <p className="sp-now" data-testid="step-now">
          {shown.text}
        </p>
      ) : null}
      {canEdit ? (
        <ol className="ip-steps sp-list" aria-label="Steps, in order">
          {steps.map((s, i) => (
            <li key={`${i}-${s.title}`} className="sp-item" data-state={s.state}>
              <Checkbox checked={s.state === "done"} disabled={busy} onChange={(on) => onChange!(ticked(steps, i, on))} label={s.title} />
              <Button
                variant="ghost"
                size="sm"
                className="sp-remove"
                disabled={busy}
                onClick={() => onChange!(steps.filter((_, j) => j !== i))}
                title={`Remove step: ${s.title}`}
              >
                Remove
              </Button>
            </li>
          ))}
        </ol>
      ) : shown ? (
        <ol className="ip-steps" aria-label="Steps, in order">
          {shown.steps.map((s, i) => (
            <li key={i} className="ip-step" data-mark={s.seg === "d" ? "done" : s.seg === "r" ? "now" : "later"}>
              <span className="ip-step-mark" aria-hidden>
                <StepMark seg={s.seg} />
              </span>
              <span className="ip-step-t">
                {s.title}
                <span className="sr-only"> ({SEG_WORD[s.seg]})</span>
              </span>
            </li>
          ))}
        </ol>
      ) : null}
      {canEdit && steps.length < RUN_STEPS_MAX ? (
        <form className="sp-add" onSubmit={add}>
          <Input
            aria-label="Add a step"
            placeholder="Add a step"
            value={draft}
            maxLength={120}
            autoFocus={adding}
            disabled={busy}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => {
              if (!draft.trim()) onAddingDone?.();
            }}
          />
          <Button type="submit" size="sm" disabled={busy || !draft.trim()}>
            Add
          </Button>
        </form>
      ) : null}
    </section>
  );
}
