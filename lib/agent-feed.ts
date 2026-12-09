/**
 * The requester feed (docs/duet.md): what happened on tasks an agent started or handed off, as compact,
 * model-friendly entries behind a cursor. Pure (no DB): types, cursor maths and the one-line digest that rides
 * along on every MCP tool result. Persistence and queries live in server/agent-access/feed.ts.
 */

export const FEED_KINDS = [
  /** the task's agent reported a key moment (progress, notice, CI, release, lock) */
  "progress",
  /** the run finished */
  "done",
  /** the run failed */
  "failed",
  /** the run was interrupted (its session ended) */
  "interrupted",
  /** the run picked up again */
  "resumed",
  /** the task's agent asked YOU (the requester) something: answer with jarvis_answer_question */
  "question_for_you",
  /** someone (the owner in the task chat, or you) answered a question */
  "answered",
  /** the task's agent asked the OWNER a decision (D-n): only the owner can answer it, in Atlas */
  "owner_decision",
  /** the owner answered a decision on the task */
  "owner_answered",
  /** the task chat is paused on an approval only the owner can give in Atlas */
  "approval_needed",
  /** the task chat's turn ended but its agent never reported: read its last reply with jarvis_task_status */
  "chat_idle",
] as const;
export type FeedKind = (typeof FEED_KINDS)[number];

export type FeedEntry = {
  /** stable id (run event id, `dec:<id>:…` or `chat:<hermes run id>`) */
  id: string;
  at: string;
  kind: FeedKind;
  itemId: string;
  /** the task's title */
  task: string;
  /** the run, when the entry belongs to one */
  run?: string;
  /** one line */
  text: string;
  /** question_for_you: pass to jarvis_answer_question */
  questionId?: string;
  choices?: string[];
  /** owner_decision / owner_answered */
  decision?: string;
  answer?: string;
};

/** Entries an agent should act on now, before everything else. */
export const URGENT_KINDS: readonly FeedKind[] = ["question_for_you", "failed", "approval_needed", "owner_decision"];

/** What a task is doing right now, in one word, for jarvis_task_status. */
export const TASK_STATES = [
  "not_started",
  "working",
  "needs_your_answer",
  "waiting_for_owner_approval",
  "waiting_for_owner_decision",
  "stopped_without_report",
  "done",
  "failed",
  "interrupted",
] as const;
export type TaskState = (typeof TASK_STATES)[number];

/**
 * One rule for the task's state, most actionable first. `turn` is the task chat's latest assistant turn as Atlas
 * knows it (running / waiting on an approval / ended), `turnEndedAfterReport` = it ended after the run's last report.
 */
export function deriveTaskState(s: {
  runState: string | null;
  turn: "running" | "approval" | "ended" | null;
  turnEndedAfterReport: boolean;
  openQuestionsForYou: number;
  openOwnerDecisions: number;
}): TaskState {
  if (!s.runState) return s.turn === "running" ? "working" : "not_started";
  if (s.openQuestionsForYou > 0) return "needs_your_answer";
  if (s.turn === "approval") return "waiting_for_owner_approval";
  if (s.runState === "done" || s.runState === "failed" || s.runState === "interrupted") return s.runState;
  if (s.openOwnerDecisions > 0) return "waiting_for_owner_decision";
  if (s.turn === "ended" && s.turnEndedAfterReport) return "stopped_without_report";
  return "working";
}

/** What the requester should do next, per state (short, imperative; shown as `next` in jarvis_task_status). */
export const NEXT_STEP: Record<TaskState, string> = {
  not_started: "Start it with jarvis_start_task.",
  working: "It is working. Wait with jarvis_wait_for_update, or check back later with jarvis_updates.",
  needs_your_answer: "Answer its question with jarvis_answer_question.",
  waiting_for_owner_approval: "Only the owner can approve this, in Atlas. Tell the owner what it is waiting on.",
  waiting_for_owner_decision: "Only the owner can answer a decision (D-n), in Atlas Needs you. Tell the owner; do not answer it yourself.",
  stopped_without_report:
    "Its chat went quiet without reporting. Read lastReply. If the owner wants it to continue, steer it with jarvis_steer_task (ownerAsked).",
  done: "It finished. Tell the owner the result; only the owner can settle the task.",
  failed: "It failed. Tell the owner why (summary) and ask whether to retry.",
  interrupted: "Its session ended before it finished. Ask the owner whether to start it again.",
};

/** Cursor = the last delivered (at, id). Entries strictly after it are unread. */
export function encodeCursor(at: string, id: string): string {
  return Buffer.from(JSON.stringify([at, id]), "utf8").toString("base64url");
}
export function decodeCursor(cursor: string | null | undefined): { at: string; id: string } | null {
  if (!cursor) return null;
  try {
    const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
    if (Array.isArray(v) && typeof v[0] === "string" && typeof v[1] === "string" && !Number.isNaN(Date.parse(v[0]))) return { at: v[0], id: v[1] };
  } catch {
    /* fall through */
  }
  return null;
}
/**
 * Order = (time, ord). `ord` breaks same-millisecond ties in insertion order (run events: their SQLite rowid);
 * random ids never decide order, or a cursor could land past an unread same-millisecond entry.
 */
type Ordered = Pick<FeedEntry, "at" | "id"> & { ord?: string };
export const entryKey = (e: Ordered) => `${new Date(e.at).toISOString()}\u0000${e.ord ?? e.id}`;
export const afterCursor = (e: Ordered, c: { at: string; id: string } | null) => !c || entryKey(e) > entryKey({ at: c.at, id: c.id });
export const sortEntries = <T extends Ordered>(list: T[]) => [...list].sort((a, b) => (entryKey(a) < entryKey(b) ? -1 : 1));
/** The cursor right after this entry. */
export const cursorAfter = (e: Ordered) => encodeCursor(e.at, e.ord ?? e.id);

const PLURAL: Record<FeedKind, [string, string]> = {
  progress: ["progress report", "progress reports"],
  done: ["finished", "finished"],
  failed: ["failed", "failed"],
  interrupted: ["interrupted", "interrupted"],
  resumed: ["resumed", "resumed"],
  question_for_you: ["question for you", "questions for you"],
  answered: ["answer", "answers"],
  owner_decision: ["decision for the owner", "decisions for the owner"],
  owner_answered: ["owner answer", "owner answers"],
  approval_needed: ["approval waiting on the owner", "approvals waiting on the owner"],
  chat_idle: ["chat stopped without a report", "chats stopped without a report"],
};

/**
 * The one line appended to every tool result while updates are unread, so the agent notices on its next call
 * (no MCP client surfaces server pushes between turns). Most urgent kinds first. Null when nothing is unread.
 */
export function digestLine(unread: Pick<FeedEntry, "kind">[], more = false): string | null {
  if (!unread.length) return null;
  const counts = new Map<FeedKind, number>();
  for (const e of unread) counts.set(e.kind, (counts.get(e.kind) ?? 0) + 1);
  const order = [...URGENT_KINDS, ...FEED_KINDS.filter((k) => !URGENT_KINDS.includes(k))];
  const parts = order.filter((k) => counts.has(k)).map((k) => `${counts.get(k)} ${PLURAL[k][counts.get(k)! === 1 ? 0 : 1]}`);
  const total = `${unread.length}${more ? "+" : ""}`;
  return `[Atlas] ${total} unread update${unread.length === 1 && !more ? "" : "s"} on tasks you started: ${parts.join(", ")}. Call jarvis_updates to read them${counts.has("question_for_you") ? " and answer with jarvis_answer_question" : ""}.`;
}
