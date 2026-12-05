/**
 * Home as the dashboard (docs/brief.md "Home"): the pure choices behind the pieces the brief page adds when it is
 * Home. What is running now, which open decisions join the Today path, and which picks the owner can mark done
 * from there. Atlas data only; nothing here calls a model.
 */
import type { NextAction } from "@/lib/contracts";
import type { CoordinatorRunRow } from "@/lib/coordinator/runs-view";
import { sortDecisions, type DecisionEntry } from "@/lib/decisions";
import { viewOfEntry, type DecisionView } from "@/lib/decision-view";

/** How many chips the running strip shows before "All N". */
export const RUNNING_MAX = 6;
/** How many open decisions join the Today path before "N more need you". */
export const PATH_DECISIONS = 2;

export type RunningChip = { id: string; ref: string; title: string; state: "running" | "waiting"; href: string };

/**
 * The work running for the owner right now, as chips for the strip: top-level runs that are running or waiting
 * on them. Waiting ones first (they need a look), then running ones, newest started first. Each links to its task
 * (a run always belongs to one; one that somehow doesn't has nowhere to link and is left out).
 */
export function runningNow(runs: readonly CoordinatorRunRow[]): RunningChip[] {
  return runs
    .filter((r) => !r.parentRunId && r.itemId && (r.state === "running" || r.state === "waiting"))
    .sort((a, b) => Number(b.state === "waiting") - Number(a.state === "waiting") || b.seq - a.seq)
    .map((r) => ({
      id: r.id,
      ref: r.ref,
      title: (r.itemTitle || r.title).trim() || r.ref,
      state: r.state as "running" | "waiting",
      href: `/areas?item=${encodeURIComponent(r.itemId)}`,
    }));
}

/**
 * The open decisions that lead the Today path, in the inbox's own order (newest first, as the Decisions page and
 * the Next up card list them), each with its inbox key (so the Next up card can leave it out), and how many more
 * there are. Only questions answered with a tap join: approvals and workflow proposals open where they live.
 */
export function pathDecisions(entries: readonly DecisionEntry[], max = PATH_DECISIONS): { items: { key: string; view: DecisionView }[]; more: number } {
  const items = sortDecisions([...entries]).flatMap((e) => {
    const view = viewOfEntry(e);
    return view ? [{ key: e.key, view }] : [];
  });
  return { items: items.slice(0, max), more: Math.max(0, items.length - max) };
}

/**
 * How a pick is marked done from the path, when the owner does it by hand: a to-do completes through its source
 * (with readback), a Skylight chore through the confirmed Skylight write (with Undo), an Atlas task by settling
 * it (with Undo). Anything else (an approval, a safety alert, work an agent is on) opens instead.
 */
export type PickDone = { kind: "todo" } | { kind: "skylight" } | { kind: "work"; itemId: string };

export function pickDone(a: NextAction | undefined, opts: { skylightWritable: boolean; work: boolean }): PickDone | null {
  if (!a || a.status !== "open") return null;
  if (a.rank?.tier === "critical") return null;
  if (a.source === "skylight") return opts.skylightWritable && a.skylight?.kind === "chore" ? { kind: "skylight" } : null;
  if (a.source === "work") {
    const m = /^target:(.+)$/.exec(a.sourceId);
    return opts.work && m ? { kind: "work", itemId: m[1]! } : null;
  }
  if (a.source === "todos" && (a.primaryAction?.kind === "complete" || a.secondaryActions?.includes("complete"))) return { kind: "todo" };
  return null;
}
