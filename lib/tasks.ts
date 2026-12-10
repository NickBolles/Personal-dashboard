/**
 * Unified tasks (to-dos and chores) across providers: Skylight (chores + lists), Home Assistant to-do lists
 * (which also covers Google Tasks when Home Assistant's Google Tasks integration is set up) and Atlas' own to-dos.
 * Pure and client-safe: ids, capability flags, input schemas and search scoring. The server side lives in
 * server/tasks/** and is exposed to agents as the `jarvis_tasks_*` MCP tools (docs/tasks.md).
 *
 * Ids are stable strings `<provider>:<listId>:<itemId>` (list ids `<provider>:<listId>`). The item part may
 * itself contain colons (Home Assistant uids are free text), so parse with `parseTaskId`, never `split(":")`.
 */
import { z } from "zod";
import { addDays, localDate } from "@/lib/time";

export const TASK_PROVIDERS = ["skylight", "home_assistant", "atlas"] as const;
export type TaskProvider = (typeof TASK_PROVIDERS)[number];

export const TASK_PROVIDER_LABELS: Record<TaskProvider, string> = {
  skylight: "Skylight",
  home_assistant: "Home Assistant",
  atlas: "Atlas",
};

/**
 * What a list (and every task on it) supports. Writes a provider can't do are refused with `unsupported`.
 * Deleting is deliberately not offered here: remove things in the provider's own app (or let the owner decide).
 */
export type TaskCapabilities = {
  create: boolean;
  rename: boolean;
  notes: boolean;
  due: boolean;
  /** Due may carry a time of day (else date only). */
  dueTime: boolean;
  assign: boolean;
  complete: boolean;
  uncomplete: boolean;
  /** Writes record an inverse, so Undo works (Skylight: 24 h; others: 24 h for the owner, 7 days for agents). */
  undo: boolean;
};

export const NO_CAPABILITIES: TaskCapabilities = {
  create: false,
  rename: false,
  notes: false,
  due: false,
  dueTime: false,
  assign: false,
  complete: false,
  uncomplete: false,
  undo: false,
};

export type TaskStatus = "open" | "completed" | "skipped";

export type TaskList = {
  /** `<provider>:<listId>` */
  id: string;
  provider: TaskProvider;
  listId: string;
  name: string;
  kind: "chores" | "list";
  /** Open items when the provider says (Home Assistant's entity state, Skylight snapshot counts). */
  open?: number;
  capabilities: TaskCapabilities;
  /** Why writes are off (e.g. "Skylight changes are off in Settings"), when they are. */
  readOnlyReason?: string;
};

export type UnifiedTask = {
  /** `<provider>:<listId>:<itemId>` */
  id: string;
  provider: TaskProvider;
  listId: string;
  listName: string;
  title: string;
  notes?: string;
  /** YYYY-MM-DD, or an ISO instant when the provider keeps a time of day. */
  due?: string;
  status: TaskStatus;
  done: boolean;
  completedAt?: string;
  /** Who it is for, when the provider knows (Skylight chores). */
  assignee?: { kind: "mine" | "up_for_grabs" | "other"; name?: string };
  recurring?: boolean;
  updatedAt?: string;
  /** Open in Atlas (or the provider). */
  href?: string;
};

export type TaskWriteResult = {
  ok: true;
  message: string;
  task?: UnifiedTask;
  /** Pass to undo (owner: POST /api/tasks/undo; agents: jarvis_tasks_undo). Absent when the write can't be undone. */
  undoId?: string;
};

const ID_PART = /^[^\s:]{1,200}$/;

export function taskListId(provider: TaskProvider, listId: string) {
  return `${provider}:${listId}`;
}

export function taskId(provider: TaskProvider, listId: string, itemId: string) {
  return `${provider}:${listId}:${itemId}`;
}

/** `<provider>:<listId>:<itemId>` → parts (itemId keeps any further colons). null when malformed. */
export function parseTaskId(id: string): { provider: TaskProvider; listId: string; itemId: string } | null {
  const a = id.indexOf(":");
  const b = a < 0 ? -1 : id.indexOf(":", a + 1);
  if (a < 0 || b < 0) return null;
  const provider = id.slice(0, a);
  const listId = id.slice(a + 1, b);
  const itemId = id.slice(b + 1);
  if (!(TASK_PROVIDERS as readonly string[]).includes(provider) || !ID_PART.test(listId) || !itemId || itemId.length > 300) return null;
  return { provider: provider as TaskProvider, listId, itemId };
}

/** `<provider>:<listId>` → parts. null when malformed. */
export function parseTaskListId(id: string): { provider: TaskProvider; listId: string } | null {
  const a = id.indexOf(":");
  if (a < 0) return null;
  const provider = id.slice(0, a);
  const listId = id.slice(a + 1);
  if (!(TASK_PROVIDERS as readonly string[]).includes(provider) || !ID_PART.test(listId)) return null;
  return { provider: provider as TaskProvider, listId };
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const instant = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/, "ISO date-time with offset, e.g. 2026-12-07T09:00:00-06:00");
export const taskDue = z.union([day, instant]);
const taskRef = z.string().trim().min(3).max(400);
const listRef = z.string().trim().min(3).max(220);

export const taskSearchInput = z
  .object({
    q: z.string().trim().max(200).optional().describe("Words to match in the title, notes or list name. Leave out to list everything."),
    provider: z.enum(TASK_PROVIDERS).optional(),
    list: listRef.optional().describe("A list id from jarvis_tasks_list_lists, e.g. skylight:chores or home_assistant:todo.shopping_list"),
    includeDone: z.boolean().optional().describe("Also return completed/skipped tasks (recent ones only)"),
    due: z.enum(["overdue", "today", "week", "none"]).optional().describe("overdue, due today (or before), due within 7 days, or no due date"),
    assignee: z.enum(["mine", "up_for_grabs", "other"]).optional().describe("Skylight chores only"),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .strict();
export type TaskSearchInput = z.infer<typeof taskSearchInput>;

export const taskCreateInput = z
  .object({
    list: listRef.describe("List id from jarvis_tasks_list_lists (must have capabilities.create)"),
    title: z.string().trim().min(1).max(300),
    notes: z.string().trim().max(2000).optional(),
    due: taskDue.optional(),
  })
  .strict();
export type TaskCreateInput = z.infer<typeof taskCreateInput>;

export const taskUpdateInput = z
  .object({
    id: taskRef,
    title: z.string().trim().min(1).max(300).optional(),
    notes: z.string().trim().max(2000).optional(),
    due: taskDue.optional(),
    /** Skylight chores: a member name or id from the list's members (claim = your own member). */
    assignee: z.string().trim().min(1).max(100).optional(),
  })
  .strict()
  .refine((v) => v.title !== undefined || v.notes !== undefined || v.due !== undefined || v.assignee !== undefined, "Change at least one field");
export type TaskUpdateInput = z.infer<typeof taskUpdateInput>;

export const taskCompleteInput = z
  .object({
    id: taskRef,
    done: z.boolean().optional().describe("false reopens a completed task (default true)"),
  })
  .strict();
export type TaskCompleteInput = z.infer<typeof taskCompleteInput>;

export const taskUndoInput = z.object({ undoId: z.string().trim().min(3).max(120) }).strict();

/** Lower-case words of a query (no punctuation). */
export function queryWords(q: string | undefined): string[] {
  return (q ?? "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, 12);
}

/** 0 = no match. Every word must appear; title hits weigh more than notes/list hits; prefix hits more than infix. */
export function taskMatchScore(task: Pick<UnifiedTask, "title" | "notes" | "listName">, words: string[]): number {
  if (!words.length) return 1;
  const title = task.title.toLowerCase();
  const rest = `${task.notes ?? ""} ${task.listName}`.toLowerCase();
  let score = 0;
  for (const w of words) {
    if (new RegExp(`(^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "u").test(title)) score += 3;
    else if (title.includes(w)) score += 2;
    else if (rest.includes(w)) score += 1;
    else return 0;
  }
  return score;
}

/** Frame-local day of a due value (date-only stays as is; instants convert in `timezone`). */
export function dueDay(due: string, timezone: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(due)) return due;
  const t = Date.parse(due);
  return Number.isNaN(t) ? due.slice(0, 10) : localDate(t, timezone);
}

/** Due filter against the household day `today` (YYYY-MM-DD). */
export function matchesDue(task: Pick<UnifiedTask, "due">, filter: TaskSearchInput["due"], today: string, timezone: string): boolean {
  if (!filter) return true;
  if (filter === "none") return !task.due;
  if (!task.due) return false;
  const d = dueDay(task.due, timezone);
  if (filter === "overdue") return d < today;
  if (filter === "today") return d <= today;
  return d <= addDays(today, 7);
}
