import "server-only";
import { eq, gt, isNull, or } from "drizzle-orm";
import { can } from "@/server/access";
import { getDb, schema } from "@/server/db";
import { newId } from "@/server/crypto";
import { HttpError } from "@/server/http/errors";
import { currentVia } from "@/server/work/actor";
import { resolveIntegration } from "@/integrations/store";
import { DAY, iso } from "@/lib/time";
import { NO_CAPABILITIES, taskId, taskListId, type TaskCapabilities, type TaskList, type TaskWriteResult, type UnifiedTask } from "@/lib/tasks";
import { auditTaskWrite, recordTaskWrite, reserveTaskWrite, type LoggedOp } from "./writes";
import { readOnly, type TaskCtx, type TaskProviderAdapter } from "./types";

/**
 * Atlas' own to-dos (local_todos). Only offered while Atlas is the canonical to-do list (Settings → Connections →
 * Todos → Atlas); otherwise the Todos page doesn't show them and new ones would be invisible.
 */
const LIST = "todos";
const CAPS: TaskCapabilities = {
  ...NO_CAPABILITIES,
  create: true,
  rename: true,
  notes: true,
  due: true,
  dueTime: true,
  complete: true,
  uncomplete: true,
  undo: true,
};

type Row = typeof schema.localTodos.$inferSelect;
type Fields = { title?: string; notes?: string | null; dueAt?: string | null; completedAt?: string | null };

const T = schema.localTodos;

function toTask(r: Row): UnifiedTask {
  return {
    id: taskId("atlas", LIST, r.id),
    provider: "atlas",
    listId: LIST,
    listName: "Atlas to-dos",
    title: r.title,
    ...(r.notes ? { notes: r.notes } : {}),
    ...(r.dueAt ? { due: r.dueAt } : {}),
    status: r.completedAt ? "completed" : "open",
    done: Boolean(r.completedAt),
    ...(r.completedAt ? { completedAt: r.completedAt } : {}),
    updatedAt: r.updatedAt,
    href: `/todos#todo-${encodeURIComponent(r.id)}`,
  };
}

const row = (id: string) => getDb().select().from(T).where(eq(T.id, id)).get();

function apply(id: string, set: Fields) {
  const res = getDb()
    .update(T)
    .set({ ...set, updatedAt: new Date().toISOString() })
    .where(eq(T.id, id))
    .run();
  if (!res.changes) throw new HttpError(404, "not_found", "No Atlas to-do with that id");
  return row(id)!;
}

const pick = (r: Row, set: Fields): Fields => Object.fromEntries(Object.keys(set).map((k) => [k, r[k as keyof Fields] ?? null])) as Fields;

async function refresh() {
  const { refreshSource } = await import("@/server/sources");
  await refreshSource("todos").catch(() => undefined);
}

async function change(ctx: TaskCtx, id: string, set: Fields, op: string, label: string): Promise<TaskWriteResult> {
  reserveTaskWrite(ctx.user.id);
  const target = taskId("atlas", LIST, id);
  const before = row(id);
  if (!before) throw new HttpError(404, "not_found", "No Atlas to-do with that id");
  const after = apply(id, set);
  const w = recordTaskWrite(ctx.user, "atlas", target, label, { op: "atlas.update", id, set }, { op: "atlas.update", id, set: pick(before, set) });
  auditTaskWrite(ctx.user, "atlas", target, op, "ok", ctx.correlationId);
  await refresh();
  return { ok: true, message: label, task: toTask(after), undoId: `task:${w.id}` };
}

export const atlasTasks: TaskProviderAdapter = {
  id: "atlas",
  readable: (user) => {
    const r = resolveIntegration("todos");
    return r.enabled && r.config.provider === "jarvis" && can(user, "todos.view");
  },

  async lists(ctx) {
    const open = getDb().select({ id: T.id }).from(T).where(isNull(T.completedAt)).all().length;
    const w = can(ctx.user, "todos.edit");
    const list: TaskList = {
      id: taskListId("atlas", LIST),
      provider: "atlas",
      listId: LIST,
      name: "Atlas to-dos",
      kind: "list",
      open,
      capabilities: w ? CAPS : readOnly(CAPS),
      ...(w ? {} : { readOnlyReason: "No permission to change to-dos." }),
    };
    return [list];
  },

  async read(_ctx, { listId, includeDone }) {
    if (listId && listId !== LIST) return { tasks: [] };
    const since = iso(Date.now() - 14 * DAY);
    const rows = getDb()
      .select()
      .from(T)
      .where(includeDone ? or(isNull(T.completedAt), gt(T.completedAt, since)) : isNull(T.completedAt))
      .all();
    return { tasks: rows.map(toTask), asOf: new Date().toISOString() };
  },

  async create(ctx, _list, input) {
    reserveTaskWrite(ctx.user.id);
    const id = newId("todo");
    getDb().insert(T).values({ id, title: input.title, notes: input.notes, dueAt: input.due, createdVia: currentVia() }).run();
    const target = taskId("atlas", LIST, id);
    const label = `Add “${input.title}” to Atlas to-dos`;
    const w = recordTaskWrite(ctx.user, "atlas", target, label, { op: "atlas.create", id, title: input.title }, { op: "atlas.delete", id });
    auditTaskWrite(ctx.user, "atlas", target, "atlas.create", "ok", ctx.correlationId);
    await refresh();
    return { ok: true, message: "Added to Atlas to-dos", task: toTask(row(id)!), undoId: `task:${w.id}` };
  },

  async update(ctx, task, _list, input) {
    if (input.assignee !== undefined) throw new HttpError(400, "unsupported", "Atlas to-dos have no assignee");
    const id = task.id.slice(`atlas:${LIST}:`.length);
    const set: Fields = {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.notes !== undefined ? { notes: input.notes || null } : {}),
      ...(input.due !== undefined ? { dueAt: input.due } : {}),
    };
    return change(ctx, id, set, "atlas.update", `Change “${task.title}”`);
  },

  async setDone(ctx, task, _list, done) {
    if (task.done === done) return { ok: true, message: done ? "Already done" : "Already open", task };
    const id = task.id.slice(`atlas:${LIST}:`.length);
    return change(
      ctx,
      id,
      { completedAt: done ? new Date().toISOString() : null },
      done ? "atlas.complete" : "atlas.reopen",
      `${done ? "Mark" : "Reopen"} “${task.title}”${done ? " done" : ""}`,
    );
  },

  async runInverse(_ctx, op: LoggedOp) {
    const id = String(op.id);
    if (op.op === "atlas.delete") {
      const r = row(id);
      if (!r) throw new HttpError(404, "gone", "That to-do isn't there anymore.");
      // Undo of a create: remove it only while untouched; otherwise keep it (marked done) like work-item undo.
      if (r.updatedAt !== r.createdAt) apply(id, { completedAt: r.completedAt ?? new Date().toISOString() });
      else getDb().delete(T).where(eq(T.id, id)).run();
      await refresh();
      return { target: taskId("atlas", LIST, id), label: `Undo add “${r.title}”`, inverse: null };
    }
    if (op.op === "atlas.update") {
      const before = row(id);
      if (!before) throw new HttpError(404, "gone", "That to-do isn't there anymore.");
      const set = op.set as Fields;
      apply(id, set);
      await refresh();
      return { target: taskId("atlas", LIST, id), label: `Undo change to “${before.title}”`, inverse: { op: "atlas.update", id, set: pick(before, set) } };
    }
    throw new HttpError(409, "not_undoable", "That change can't be undone anymore.");
  },
};
