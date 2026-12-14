/**
 * Undo rules for structural operations (docs/work.md). Pure: the store loads
 * the operation and the item's latest operation and asks these.
 */

/** The toast offers Undo for ~10 s; the server accepts it a little longer (slow networks, retries). */
export const UNDO_WINDOW_MS = 10 * 60_000;

export const UNDO_KINDS = [
  "move",
  "reorder",
  "archive",
  "unarchive",
  "split",
  "fork",
  "settle",
  "ai_plan_create",
  "edit",
  "tag_rename",
  "create",
  "quick_action",
  "import",
  "primary_chat",
  "task_start",
  "task_handoff",
] as const;
export type UndoKind = (typeof UNDO_KINDS)[number];

export const UNDO_LABELS: Record<UndoKind, string> = {
  quick_action: "Quick actions updated",
  move: "Moved",
  reorder: "Reordered",
  archive: "Archived",
  unarchive: "Unarchived",
  split: "Split into a child",
  fork: "Forked",
  /** an area's auto_after_quiet policy, or an agent finishing its own work (D-66), settled it (undo reopens it to its previous status) */
  settle: "Settled",
  /** "Create N child items" from an AI plan report (undo deletes untouched children, archives the rest) */
  ai_plan_create: "Created plan children",
  /** an inline field edit (title, next action, summary, status, due date, tags, assignee); undo restores the previous values */
  edit: "Saved",
  /** Settings → Tags rename/merge (#154): undo restores every touched item's tags and the tag rows */
  tag_rename: "Renamed tag",
  /** an item an agent created through MCP (docs/agent-tools.md): undo removes it if untouched, else archives it */
  create: "Created",
  /** a portfolio map import (Phase 4): undo removes the untouched new items and the added links/tags */
  import: "Imported portfolio map",
  /** a task's primary chat was swapped ("Make primary"); undo puts the previous one back */
  primary_chat: "Primary chat changed",
  /** a bot started a task in its chat (server/work/task-runs.ts): undo stops the run */
  task_start: "Task started",
  /** a bot handed a task to another agent: undo stops the run and puts the assignee and the chat back */
  task_handoff: "Handed off",
};

/**
 * Writes an agent token made (work_ops.via = "agent:<profile>") stay undoable for a week: the owner
 * reviews agent work later, not within the 10-minute toast window.
 */
export const AGENT_UNDO_MS = 7 * 24 * 60 * 60_000;

/** The undo window for an op (auto-settle and agent ops are longer). */
export function undoWindowFor(op: { kind: string; via?: string | null }, autoSettleMs: number): number | undefined {
  if (op.kind === "settle") return autoSettleMs;
  if (op.via?.startsWith("agent:")) return AGENT_UNDO_MS;
  return undefined;
}

/** work_ops.item_id for tag rename/merge ops: one per-user stack, so only the latest one can be undone. */
export const TAG_OPS_ITEM = "tags";
/** work_ops.item_id for portfolio map imports (one per-user stack). */
export const IMPORT_OPS_ITEM = "portfolio-import";

/** Fields an "edit" op can restore. */
export const EDIT_UNDO_FIELDS = ["title", "summary", "nextAction", "targetDate", "status", "tags", "assignee", "decision"] as const;

/** `seq` = SQLite rowid (insertion order) when the caller loaded it: breaks same-millisecond ties. */
export type OpLike = { id: string; createdAt: string; undoneAt: string | null; seq?: number };

export type UndoCheck = { ok: true } | { ok: false; code: "already_undone" | "superseded" | "expired"; message: string };

/**
 * An operation can be undone once, only while it is still the latest
 * structural operation on its item, and only within the window.
 */
export function undoCheck(op: OpLike, latestOpId: string | null, now: Date, windowMs = UNDO_WINDOW_MS): UndoCheck {
  if (op.undoneAt) return { ok: false, code: "already_undone", message: "Already undone" };
  if (latestOpId !== op.id) return { ok: false, code: "superseded", message: "Something else changed this item since, so undo isn't safe" };
  if (now.getTime() - new Date(op.createdAt).getTime() > windowMs) return { ok: false, code: "expired", message: "Too late to undo" };
  return { ok: true };
}

/**
 * Latest operation first: newest createdAt, then the higher insertion seq (two quick edits often
 * share a millisecond), then id (random, so only a last-resort deterministic tie-break).
 */
export function latestOp<T extends OpLike>(ops: T[]): T | null {
  return [...ops].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || (b.seq ?? -1) - (a.seq ?? -1) || b.id.localeCompare(a.id))[0] ?? null;
}

/**
 * Undoing a split/fork deletes the new item only if nobody touched it since it
 * was created: no edits, no events beyond its creation, no children, packets,
 * validations, dependencies, or links beyond the ones copied at creation.
 * Otherwise the item is archived instead (nothing is lost).
 */
export function isUntouched(x: {
  createdAt: string;
  updatedAt: string;
  eventKinds: string[];
  children: number;
  packets: number;
  validations: number;
  links: number;
  copiedLinks: number;
  dependencies?: number;
  /** lineage edges that point at it (something was forked/split from it) */
  derived?: number;
}) {
  return (
    x.updatedAt === x.createdAt &&
    x.eventKinds.every((k) => k === "created") &&
    x.children === 0 &&
    x.packets === 0 &&
    x.validations === 0 &&
    (x.dependencies ?? 0) === 0 &&
    (x.derived ?? 0) === 0 &&
    x.links === x.copiedLinks
  );
}
