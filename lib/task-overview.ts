/**
 * The top of a task's Overview (app/(shell)/areas/WorkView.tsx), in the prototype's order: the Next card tinted by
 * what the task needs, the latest report inline, then "What Atlas is doing" (the live session's steps). Pure and
 * client-safe; components/work/TaskOverview.tsx draws them.
 */
import type { RunEvent } from "@/lib/cw-runs";
import type { ItemWorkRow } from "@/lib/item-page";
import type { Session } from "@/lib/sessions";
import type { WorkState } from "@/lib/work-words";

/** The Next card's tint: what the owner should feel first. Null draws it untinted. */
export type NextTone = "needs" | "failed" | "working" | "done";

export function nextTone(input: {
  /** something waits on the owner (a decision, a run that needs approval) */
  needsOwner: boolean;
  /** a run failed or stalled (lib/item-escalation.ts) and no agent is asking */
  trouble: boolean;
  rows: readonly Pick<ItemWorkRow, "state">[];
  closed: boolean;
}): NextTone | null {
  if (input.closed) return "done";
  if (input.trouble) return "failed";
  if (input.needsOwner) return "needs";
  if (input.rows.some((row) => row.state === "working")) return "working";
  return null;
}

/** The newest thing an agent reported on the task: an AI report, or what a run said it did. */
export type TaskReport = {
  key: string;
  title: string;
  /** Markdown, as the source wrote it. */
  body: string;
  at: string | null;
  /** The row's state, which tints the card (needs, working, done...). */
  state: WorkState;
  /** "R-12" for a run, null for an AI report. */
  ref: string | null;
  /** The AI report to open in full, when it is one. */
  reportId: string | null;
};

const NO_SUMMARY = /^\(?no summary\s*[—–-]\s*status=/i;
const flat = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

export function taskReport(rows: readonly ItemWorkRow[]): TaskReport | null {
  const found: TaskReport[] = [];
  for (const row of rows) {
    if (row.kind === "report") {
      const r = row.report;
      if (r.supersededBy || r.archivedAt) continue;
      const body = (r.bodyMd || r.summary).trim();
      if (!body) continue;
      found.push({ key: row.key, title: r.title, body, at: r.createdAt, state: row.state, ref: null, reportId: r.id });
    } else if (row.kind === "run") {
      const said = (row.run.summary ?? "").trim();
      // A placeholder, or a summary that only repeats the title, is not a report.
      if (!said || NO_SUMMARY.test(said) || flat(said) === flat(row.run.title)) continue;
      found.push({ key: row.key, title: row.run.title, body: said, at: row.run.updatedAt, state: row.state, ref: row.refId, reportId: null });
    }
  }
  found.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  return found[0] ?? null;
}

/** The session "What Atlas is doing" follows: a run in flight, the one that needs you first. */
export function doingSession(sessions: readonly Session[]): Session | null {
  const live = sessions.filter((s) => s.source === "run" && !!s.ref && s.state !== "ended");
  const rank = (s: Session) => (s.state === "needs_input" || s.state === "your_turn" ? 0 : s.state === "running" ? 1 : 2);
  return [...live].sort((a, b) => rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
}

export type DoingStep = { id: string; text: string; at: string; mark: "done" | "now" | "waiting" };

/** How many steps the list shows: the latest ones, oldest first. */
export const DOING_SHOWN = 6;

/**
 * The live session's steps: what it reported, oldest first, each earlier one ticked, the latest one spinning while
 * the session runs (a hollow mark while it waits). Fewer than two steps say nothing the session row does not.
 */
export function doingSteps(events: readonly RunEvent[], session: Pick<Session, "state">): DoingStep[] {
  const said = events
    .filter((e) => e.type === "progress" && e.summary.trim())
    .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
    .slice(-DOING_SHOWN);
  if (said.length < 2) return [];
  const lastMark: DoingStep["mark"] = session.state === "running" ? "now" : "waiting";
  return said.map((e, i) => ({ id: e.id, text: e.summary.trim(), at: e.at, mark: i === said.length - 1 ? lastMark : "done" }));
}
