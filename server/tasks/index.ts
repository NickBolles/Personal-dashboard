import "server-only";
import { HttpError } from "@/server/http/errors";
import { can } from "@/server/access";
import { undoWrite } from "@/server/skylight-writes";
import { currentVia } from "@/server/work/actor";
import { getDb, schema } from "@/server/db";
import { eq } from "drizzle-orm";
import {
  TASK_PROVIDERS,
  matchesDue,
  parseTaskId,
  parseTaskListId,
  queryWords,
  taskMatchScore,
  type TaskCreateInput,
  type TaskList,
  type TaskProvider,
  type TaskSearchInput,
  type TaskUpdateInput,
  type TaskWriteResult,
  type UnifiedTask,
} from "@/lib/tasks";
import { skylightTasks } from "./skylight";
import { homeAssistantTasks } from "./home-assistant";
import { atlasTasks } from "./atlas";
import { auditTaskWrite, claimUndo, markUndone, recordTaskWrite, reserveTaskWrite } from "./writes";
import type { TaskCtx, TaskProviderAdapter, TaskUser } from "./types";

/**
 * The unified tasks layer (docs/tasks.md): one search / list / create / update / complete / undo over every task
 * provider Atlas is connected to. Used by the agent MCP tools (`jarvis_tasks_*`, server/agent-access/todo-tools.ts)
 * and the owner API (/api/tasks/**). A provider that fails or times out drops out of a search (reported in
 * `sources`) instead of failing it.
 */
export const PROVIDERS: Record<TaskProvider, TaskProviderAdapter> = { skylight: skylightTasks, home_assistant: homeAssistantTasks, atlas: atlasTasks };

const READ_TIMEOUT_MS = 8000;

export type SourceReport = { provider: TaskProvider; ok: boolean; asOf?: string; error?: string };

export async function taskCtx(user: TaskUser, correlationId: string): Promise<TaskCtx> {
  const { adapterContext } = await import("@/server/sources");
  const c = adapterContext();
  return { user, correlationId, timezone: c.timezone, today: c.today };
}

function withTimeout<T>(p: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} didn't answer in time`)), READ_TIMEOUT_MS);
    }),
  ]);
}

const errText = (e: unknown) => (e instanceof Error ? e.message : "error").slice(0, 200);

function readable(user: TaskUser, only?: TaskProvider): TaskProviderAdapter[] {
  return TASK_PROVIDERS.filter((p) => !only || p === only)
    .map((p) => PROVIDERS[p])
    .filter((p) => p.readable(user));
}

function adapterFor(user: TaskUser, provider: TaskProvider) {
  const a = PROVIDERS[provider];
  if (!a.readable(user)) throw new HttpError(404, "not_found", `${provider} tasks aren't connected (or you can't see them)`);
  return a;
}

export async function listTaskLists(ctx: TaskCtx, only?: TaskProvider): Promise<{ lists: TaskList[]; sources: SourceReport[] }> {
  const got = await Promise.all(
    readable(ctx.user, only).map(async (p) => {
      try {
        return { lists: await withTimeout(p.lists(ctx), p.id), report: { provider: p.id, ok: true } as SourceReport };
      } catch (e) {
        return { lists: [] as TaskList[], report: { provider: p.id, ok: false, error: errText(e) } as SourceReport };
      }
    }),
  );
  return { lists: got.flatMap((g) => g.lists), sources: got.map((g) => g.report) };
}

async function findList(ctx: TaskCtx, ref: string): Promise<TaskList> {
  const p = parseTaskListId(ref);
  if (!p) throw new HttpError(400, "validation", "List ids look like <provider>:<listId> (see jarvis_tasks_list_lists)");
  const lists = await adapterFor(ctx.user, p.provider).lists(ctx);
  const l = lists.find((x) => x.listId === p.listId);
  if (!l) throw new HttpError(404, "not_found", "No list with that id");
  return l;
}

export async function searchTasks(ctx: TaskCtx, input: TaskSearchInput) {
  const listRef = input.list ? parseTaskListId(input.list) : null;
  if (input.list && !listRef) throw new HttpError(400, "validation", "List ids look like <provider>:<listId>");
  if (listRef && input.provider && listRef.provider !== input.provider) throw new HttpError(400, "validation", "list and provider disagree");
  const only = listRef?.provider ?? input.provider;
  const includeDone = input.includeDone ?? false;
  const got = await Promise.all(
    readable(ctx.user, only).map(async (p) => {
      try {
        const r = await withTimeout(p.read(ctx, { listId: listRef?.listId, includeDone }), p.id);
        // Some lists unreadable: the rest still count, but the source is not "ok" (a missing task may just be unread).
        const partial = r.failed?.length ? { ok: false, error: `Couldn't read ${r.failed.join(", ")}`.slice(0, 200) } : { ok: true };
        return { tasks: r.tasks, report: { provider: p.id, ...partial, ...(r.asOf ? { asOf: r.asOf } : {}) } as SourceReport };
      } catch (e) {
        return { tasks: [] as UnifiedTask[], report: { provider: p.id, ok: false, error: errText(e) } as SourceReport };
      }
    }),
  );
  const words = queryWords(input.q);
  const scored = got
    .flatMap((g) => g.tasks)
    .filter(
      (t) =>
        (includeDone || t.status === "open") && matchesDue(t, input.due, ctx.today, ctx.timezone) && (!input.assignee || t.assignee?.kind === input.assignee),
    )
    .map((t) => ({ t, s: taskMatchScore(t, words) }))
    .filter((x) => x.s > 0)
    .sort(
      (a, b) => b.s - a.s || Number(a.t.done) - Number(b.t.done) || (a.t.due ?? "9999").localeCompare(b.t.due ?? "9999") || a.t.title.localeCompare(b.t.title),
    );
  const limit = input.limit ?? 25;
  return { tasks: scored.slice(0, limit).map((x) => x.t), total: scored.length, truncated: scored.length > limit, sources: got.map((g) => g.report) };
}

/** One task by id (fresh read of its list). */
export async function getTask(ctx: TaskCtx, id: string): Promise<{ task: UnifiedTask; list: TaskList }> {
  const p = parseTaskId(id);
  if (!p) throw new HttpError(400, "validation", "Task ids look like <provider>:<listId>:<itemId> (from jarvis_tasks_search)");
  const adapter = adapterFor(ctx.user, p.provider);
  const list = await findList(ctx, `${p.provider}:${p.listId}`);
  // Fresh: a cached "already done" would turn a real reopen/complete into a no-op.
  const { tasks } = await adapter.read(ctx, { listId: p.listId, includeDone: true, fresh: true });
  const task = tasks.find((t) => t.id === id);
  if (!task) throw new HttpError(404, "not_found", "No task with that id (it may be done long ago or removed: search again)");
  return { task, list };
}

function needs(list: TaskList, cap: keyof TaskList["capabilities"], what: string) {
  if (!list.capabilities[cap])
    throw new HttpError(
      list.readOnlyReason ? 403 : 400,
      list.readOnlyReason ? "read_only" : "unsupported",
      list.readOnlyReason ?? `${list.name} doesn't support ${what}`,
    );
}

export async function createTask(ctx: TaskCtx, input: TaskCreateInput): Promise<TaskWriteResult> {
  const list = await findList(ctx, input.list);
  needs(list, "create", "adding items");
  const { list: _l, ...rest } = input;
  return PROVIDERS[list.provider].create(ctx, list, rest);
}

export async function updateTask(ctx: TaskCtx, input: TaskUpdateInput): Promise<TaskWriteResult> {
  const { task, list } = await getTask(ctx, input.id);
  if (input.title !== undefined) needs(list, "rename", "renaming");
  if (input.notes !== undefined) needs(list, "notes", "notes");
  if (input.due !== undefined) needs(list, "due", "due dates");
  if (input.assignee !== undefined) needs(list, "assign", "assignees");
  const { id: _id, ...rest } = input;
  return PROVIDERS[list.provider].update(ctx, task, list, rest);
}

export async function setTaskDone(ctx: TaskCtx, id: string, done: boolean): Promise<TaskWriteResult> {
  const { task, list } = await getTask(ctx, id);
  needs(list, done ? "complete" : "uncomplete", done ? "checking off" : "reopening");
  return PROVIDERS[list.provider].setDone(ctx, task, list, done);
}

/**
 * Undo a task write by its undoId: `skylight:<id>` (skylight_writes, 24 h, same as the Skylight page) or
 * `task:<id>` (task_writes). Agents may only undo writes made through their own profile.
 */
export async function undoTask(ctx: TaskCtx, undoId: string): Promise<{ ok: true; message: string }> {
  const m = /^(skylight|task):([A-Za-z0-9_-]{6,80})$/.exec(undoId);
  if (!m) throw new HttpError(400, "validation", "Unknown undoId");
  const via = currentVia();
  // Undo is a write: it needs the provider's write permission now, not just when the change was made.
  const mayWrite = (provider: TaskProvider) => can(ctx.user, provider === "skylight" ? "skylight.write" : "todos.edit");
  if (m[1] === "skylight") {
    if (!mayWrite("skylight")) throw new HttpError(403, "forbidden", "No permission to change Skylight.");
    if (via?.startsWith("agent:")) {
      const row = getDb().select({ via: schema.skylightWrites.via }).from(schema.skylightWrites).where(eq(schema.skylightWrites.id, m[2]!)).get();
      if (row && row.via !== via) throw new HttpError(403, "not_yours", "Agents can only undo their own task changes.");
    }
    await undoWrite(m[2]!, ctx.user, { correlationId: ctx.correlationId });
    const { refreshSource } = await import("@/server/sources");
    await refreshSource("skylight").catch(() => undefined);
    return { ok: true, message: "Undone in Skylight" };
  }
  const claimed = claimUndo(m[2]!, ctx.user);
  try {
    const provider = claimed.row.provider as TaskProvider;
    if (!mayWrite(provider)) throw new HttpError(403, "forbidden", "No permission to change to-dos.");
    const adapter = PROVIDERS[provider];
    if (!adapter?.runInverse || !adapter.readable(ctx.user)) throw new HttpError(409, "not_undoable", "That change can't be undone anymore.");
    reserveTaskWrite(ctx.user.id);
    try {
      const done = await adapter.runInverse(ctx, claimed.inverse);
      const undo = recordTaskWrite(ctx.user, provider, done.target, done.label, claimed.inverse, null, { undoOf: claimed.row.id });
      markUndone(claimed.row.id, undo.at);
      auditTaskWrite(ctx.user, provider, done.target, `undo:${claimed.row.op}`, "ok", ctx.correlationId);
      return { ok: true, message: "Undone" };
    } catch (err) {
      auditTaskWrite(ctx.user, provider, claimed.row.target, `undo:${claimed.row.op}`, "error", ctx.correlationId, {
        code: (err as { code?: string }).code ?? "error",
      });
      throw err;
    }
  } finally {
    claimed.release();
  }
}
