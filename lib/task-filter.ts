/**
 * The Tasks page's filters (prototype: Open, Needs you, Working, Stuck, Done): which list view each one reads, and
 * which rows it keeps. A filter keeps a project while anything inside it matches, so the tree stays a tree.
 * Pure and client-safe.
 */
import type { TaskGroup, TaskRow, TaskView } from "@/lib/task-list";
import type { TaskState } from "@/lib/task-state";

export const TASK_FILTERS = [
  { value: "flight", label: "In flight" },
  { value: "needs", label: "Needs you" },
  { value: "working", label: "Working" },
  { value: "stuck", label: "Stuck" },
  { value: "all", label: "Open" },
  { value: "done", label: "Done" },
] as const;
export type TaskFilter = (typeof TASK_FILTERS)[number]["value"];

export const isTaskFilter = (v: string | null): v is TaskFilter => TASK_FILTERS.some((f) => f.value === v);

/** The list each filter reads from the server. */
export const viewOfFilter = (f: TaskFilter): TaskView => (f === "flight" ? "flight" : f === "done" ? "done" : "all");

const STATES: Partial<Record<TaskFilter, readonly TaskState[]>> = {
  needs: ["needs"],
  working: ["working"],
  stuck: ["stalled", "failed"],
};

/** A row and what is inside it, cut to what matches; null when nothing does. */
function keep(row: TaskRow, states: readonly TaskState[]): TaskRow | null {
  const inside = (row.children ?? []).map((c) => keep(c, states)).filter((c): c is TaskRow => !!c);
  if (row.project) {
    // A project stays while something inside matches (or its roll-up says something deeper does).
    const deeper =
      row.rollup && !row.children ? states.some((s) => s !== "done" && s !== "idle" && (row.rollup![s as keyof typeof row.rollup] ?? 0) > 0) : false;
    if (!inside.length && !deeper) return null;
    return { ...row, children: inside };
  }
  return states.includes(row.state) ? row : null;
}

/** The groups as the filter shows them: Open, In flight and Done pass through (the server already picked). */
export function filterGroups(groups: readonly TaskGroup[], f: TaskFilter): TaskGroup[] {
  const states = STATES[f];
  if (!states) return [...groups];
  return groups
    .map((g) => {
      const rows = g.rows.map((r) => keep(r, states)).filter((r): r is TaskRow => !!r);
      return { ...g, rows, needs: f === "needs" ? rows.length : g.needs };
    })
    .filter((g) => g.rows.length);
}
