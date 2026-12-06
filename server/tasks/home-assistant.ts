import "server-only";
import { can } from "@/server/access";
import { HttpError, UpstreamError } from "@/server/http/errors";
import { processSingleton } from "@/server/singleton";
import { resolveIntegration } from "@/integrations/store";
import { haConn, HomeAssistantClient, type HaConn } from "@/integrations/home-assistant/client";
import { recentHaItem } from "@/integrations/todos/adapter";
import { NO_CAPABILITIES, taskId, taskListId, type TaskCapabilities, type TaskList, type TaskWriteResult, type UnifiedTask } from "@/lib/tasks";
import { auditTaskWrite, recordTaskWrite, reserveTaskWrite, type LoggedOp } from "./writes";
import { readOnly, type TaskCtx, type TaskProviderAdapter, type TaskUser } from "./types";

/**
 * Home Assistant to-do lists: every `todo.*` entity (Shopping List, Local To-do, CalDAV, and Google Tasks lists
 * when Home Assistant's Google Tasks integration is set up). Writes are the `todo.*` services with a readback,
 * logged in task_writes with the inverse (Undo) and audited. To-do items are data, not devices: the device
 * control allowlist doesn't apply (same as the Todos page's complete/snooze).
 */
const FEAT = { create: 1, delete: 2, update: 4, dueDate: 16, dueDateTime: 32, description: 64 };
const LIST_TTL = 60_000;
const ITEM_TTL = 30_000;

type HaItem = Awaited<ReturnType<typeof HomeAssistantClient.todoItems>>[number];
type CachedList = { entity: string; name: string; open?: number; features: number };
const cache = processSingleton("tasks_ha_cache", () => ({
  lists: null as { at: number; lists: CachedList[] } | null,
  items: new Map<string, { at: number; items: HaItem[] }>(),
  /** Per-list write queue: a create identifies its new item by before/after uids, so writes to one list run one at a time. */
  tails: new Map<string, Promise<unknown>>(),
}));

function serial<T>(entity: string, fn: () => Promise<T>): Promise<T> {
  const run = (cache.tails.get(entity) ?? Promise.resolve()).then(fn, fn);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  cache.tails.set(entity, tail);
  void tail.then(() => {
    if (cache.tails.get(entity) === tail) cache.tails.delete(entity);
  });
  return run;
}

export function __resetHaTaskCache() {
  cache.lists = null;
  cache.items.clear();
  cache.tails.clear();
}

function capsFor(features: number): TaskCapabilities {
  const f = features || FEAT.create | FEAT.update; // entities that don't say: the common add + update set
  const update = Boolean(f & FEAT.update);
  return {
    ...NO_CAPABILITIES,
    create: Boolean(f & FEAT.create),
    rename: update,
    notes: update && Boolean(f & FEAT.description),
    due: update && Boolean(f & (FEAT.dueDate | FEAT.dueDateTime)),
    dueTime: update && Boolean(f & FEAT.dueDateTime),
    complete: update,
    uncomplete: update,
    undo: true,
  };
}

async function entityLists(conn: HaConn, fresh = false): Promise<CachedList[]> {
  if (!fresh && cache.lists && Date.now() - cache.lists.at < LIST_TTL) return cache.lists.lists;
  const states = await HomeAssistantClient.states(conn);
  const lists = states
    .filter((s) => /^todo\.[a-z0-9_]+$/.test(s.entity_id) && s.state !== "unavailable")
    .map((s) => ({
      entity: s.entity_id,
      name: typeof s.attributes.friendly_name === "string" ? s.attributes.friendly_name : s.entity_id.slice(5).replace(/_/g, " "),
      ...(/^\d+$/.test(s.state) ? { open: Number(s.state) } : {}),
      features: typeof s.attributes.supported_features === "number" ? s.attributes.supported_features : 0,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  cache.lists = { at: Date.now(), lists };
  return lists;
}

async function items(conn: HaConn, entity: string, fresh = false): Promise<HaItem[]> {
  const hit = cache.items.get(entity);
  if (!fresh && hit && Date.now() - hit.at < ITEM_TTL) return hit.items;
  const got = await HomeAssistantClient.todoItems(conn, entity);
  cache.items.set(entity, { at: Date.now(), items: got });
  return got;
}

function toTask(entity: string, listName: string, i: HaItem): UnifiedTask {
  return {
    id: taskId("home_assistant", entity, i.uid),
    provider: "home_assistant",
    listId: entity,
    listName,
    title: i.summary,
    ...(i.description ? { notes: i.description } : {}),
    ...(i.due ? { due: i.due } : {}),
    status: i.status === "completed" ? "completed" : "open",
    done: i.status === "completed",
    ...(i.completed ? { completedAt: i.completed } : {}),
    href: "/todos",
  };
}

function writable(user: TaskUser): { ok: boolean; reason?: string } {
  return can(user, "todos.edit") ? { ok: true } : { ok: false, reason: "No permission to change to-dos." };
}

/** due → the right service field (date-only vs date-time); null clears. */
function dueField(due: string | null | undefined) {
  if (due === undefined) return {};
  if (due === null) return { due_date: null };
  return due.includes("T") ? { due_datetime: due } : { due_date: due };
}

type HaFields = { rename?: string; description?: string | null; due?: string | null; status?: "needs_action" | "completed" };

async function callUpdate(conn: HaConn, entity: string, uid: string, set: HaFields) {
  await HomeAssistantClient.callService(conn, "todo", "update_item", {
    entity_id: entity,
    item: uid,
    ...(set.rename !== undefined ? { rename: set.rename } : {}),
    ...(set.description !== undefined ? { description: set.description ?? "" } : {}),
    ...dueField(set.due),
    ...(set.status ? { status: set.status } : {}),
  });
}

function fieldsOf(i: HaItem, set: HaFields): HaFields {
  return {
    ...(set.rename !== undefined ? { rename: i.summary } : {}),
    ...(set.description !== undefined ? { description: i.description ?? null } : {}),
    ...(set.due !== undefined ? { due: i.due ?? null } : {}),
    ...(set.status ? { status: i.status } : {}),
  };
}

function sameDue(a: string | undefined, b: string | null | undefined) {
  if (!b) return !a;
  if (!a) return false;
  return b.includes("T") ? Date.parse(a) === Date.parse(b) : a.slice(0, 10) === b;
}

async function readback(conn: HaConn, entity: string, uid: string, set: HaFields): Promise<HaItem> {
  const after = (await items(conn, entity, true)).find((i) => i.uid === uid);
  if (!after) throw new UpstreamError("Home Assistant", "not_found", "The item disappeared");
  const bad =
    (set.rename !== undefined && after.summary !== set.rename) ||
    (set.status !== undefined && after.status !== set.status) ||
    (set.due !== undefined && !sameDue(after.due, set.due));
  if (bad) throw new UpstreamError("Home Assistant", "bad_response", "Home Assistant did not confirm the change");
  return after;
}

async function afterWrite(entity: string) {
  // The Todos page reads the configured entity through the todos source: keep it current.
  if (resolveIntegration("todos").config.provider === "home_assistant" && resolveIntegration("todos").config.haEntityId === entity) {
    const { refreshSource } = await import("@/server/sources");
    await refreshSource("todos").catch(() => undefined);
  }
}

async function guarded<T>(ctx: TaskCtx, target: string, op: string, fn: () => Promise<T>): Promise<T> {
  try {
    const out = await fn();
    auditTaskWrite(ctx.user, "home_assistant", target, op, "ok", ctx.correlationId);
    return out;
  } catch (err) {
    auditTaskWrite(ctx.user, "home_assistant", target, op, "error", ctx.correlationId, {
      code: (err as { code?: string; kind?: string }).code ?? (err as { kind?: string }).kind ?? "error",
    });
    throw err;
  }
}

async function update(ctx: TaskCtx, entity: string, listName: string, uid: string, set: HaFields, label: string): Promise<TaskWriteResult> {
  reserveTaskWrite(ctx.user.id);
  const target = taskId("home_assistant", entity, uid);
  const op = set.status && Object.keys(set).length === 1 ? (set.status === "completed" ? "ha.complete" : "ha.reopen") : "ha.update";
  return guarded(ctx, target, op, () =>
    serial(entity, async () => {
      const conn = haConn();
      const before = (await items(conn, entity, true)).find((i) => i.uid === uid);
      if (!before) throw new HttpError(404, "not_found", "No Home Assistant to-do with that id (refresh with jarvis_tasks_search)");
      await callUpdate(conn, entity, uid, set);
      const after = await readback(conn, entity, uid, set);
      const logged: LoggedOp = { op: "ha.update", entity, uid, set };
      const inverse: LoggedOp = { op: "ha.update", entity, uid, set: fieldsOf(before, set) };
      const row = recordTaskWrite(ctx.user, "home_assistant", target, label, logged, inverse);
      await afterWrite(entity);
      return { ok: true, message: label, task: toTask(entity, listName, after), undoId: `task:${row.id}` };
    }),
  );
}

async function listOf(entity: string): Promise<CachedList> {
  const l = (await entityLists(haConn())).find((x) => x.entity === entity);
  if (!l) throw new HttpError(404, "not_found", "No Home Assistant to-do list with that id");
  return l;
}

export const homeAssistantTasks: TaskProviderAdapter = {
  id: "home_assistant",
  readable: (user) => {
    const r = resolveIntegration("home_assistant");
    return r.enabled && Boolean(r.config.baseUrl) && can(user, "todos.view");
  },

  async lists(ctx) {
    const w = writable(ctx.user);
    return (await entityLists(haConn())).map((l): TaskList => ({
      id: taskListId("home_assistant", l.entity),
      provider: "home_assistant",
      listId: l.entity,
      name: l.name,
      kind: "list",
      ...(l.open !== undefined ? { open: l.open } : {}),
      capabilities: w.ok ? capsFor(l.features) : readOnly(capsFor(l.features)),
      ...(w.ok ? {} : { readOnlyReason: w.reason }),
    }));
  },

  async read(ctx, { listId, includeDone }) {
    const conn = haConn();
    const lists = (await entityLists(conn)).filter((l) => !listId || l.entity === listId);
    const now = new Date();
    const out: UnifiedTask[] = [];
    const failed: string[] = [];
    // A handful of lists: read them a few at a time.
    for (let i = 0; i < lists.length; i += 4) {
      const chunk = await Promise.all(lists.slice(i, i + 4).map(async (l) => ({ l, got: await items(conn, l.entity).catch(() => null) })));
      for (const { l, got } of chunk) {
        if (!got) {
          failed.push(l.name);
          continue;
        }
        for (const it of got) {
          if (it.status === "completed" && (!includeDone || !recentHaItem(it, now))) continue;
          out.push(toTask(l.entity, l.name, it));
        }
      }
    }
    if (lists.length && failed.length === lists.length) throw new UpstreamError("Home Assistant", "bad_response", "No to-do list could be read");
    return { tasks: out, asOf: new Date().toISOString(), ...(failed.length ? { failed } : {}) };
  },

  async create(ctx, list, input) {
    if (!list.capabilities.create) throw new HttpError(400, "unsupported", `${list.name} doesn't accept new items`);
    if (input.notes && !list.capabilities.notes) throw new HttpError(400, "unsupported", `${list.name} items have no notes`);
    if (input.due && (!list.capabilities.due || (input.due.includes("T") && !list.capabilities.dueTime)))
      throw new HttpError(400, "unsupported", `${list.name} doesn't take ${input.due.includes("T") ? "a due time" : "a due date"}`);
    reserveTaskWrite(ctx.user.id);
    const entity = list.listId;
    const label = `Add “${input.title}” to ${list.name}`;
    return guarded(ctx, taskListId("home_assistant", entity), "ha.add", () =>
      serial(entity, async () => {
        const conn = haConn();
        const before = new Set((await items(conn, entity, true)).map((i) => i.uid));
        await HomeAssistantClient.callService(conn, "todo", "add_item", {
          entity_id: entity,
          item: input.title,
          ...(input.notes ? { description: input.notes } : {}),
          ...dueField(input.due),
        });
        const created = (await items(conn, entity, true)).filter((i) => !before.has(i.uid) && i.summary === input.title);
        if (created.length !== 1) throw new UpstreamError("Home Assistant", "bad_response", "Home Assistant did not confirm the new item");
        const it = created[0]!;
        const target = taskId("home_assistant", entity, it.uid);
        const caps = (await listOf(entity)).features;
        const inverse: LoggedOp | null = caps & FEAT.delete || !caps ? { op: "ha.remove", entity, uid: it.uid, summary: it.summary } : null;
        const row = recordTaskWrite(ctx.user, "home_assistant", target, label, { op: "ha.add", entity, summary: input.title }, inverse);
        await afterWrite(entity);
        return { ok: true, message: `Added to ${list.name}`, task: toTask(entity, list.name, it), ...(inverse ? { undoId: `task:${row.id}` } : {}) };
      }),
    );
  },

  async update(ctx, task, list, input) {
    if (input.assignee !== undefined) throw new HttpError(400, "unsupported", "Home Assistant to-dos have no assignee");
    if (input.title !== undefined && !list.capabilities.rename) throw new HttpError(400, "unsupported", `${list.name} items can't be renamed`);
    if (input.notes !== undefined && !list.capabilities.notes) throw new HttpError(400, "unsupported", `${list.name} items have no notes`);
    if (input.due !== undefined && (!list.capabilities.due || (input.due.includes("T") && !list.capabilities.dueTime)))
      throw new HttpError(400, "unsupported", `${list.name} doesn't take ${input.due.includes("T") ? "a due time" : "a due date"}`);
    const uid = task.id.slice(`home_assistant:${list.listId}:`.length);
    const set: HaFields = {
      ...(input.title !== undefined ? { rename: input.title } : {}),
      ...(input.notes !== undefined ? { description: input.notes } : {}),
      ...(input.due !== undefined ? { due: input.due } : {}),
    };
    return update(ctx, list.listId, list.name, uid, set, `Change “${task.title}” on ${list.name}`);
  },

  async setDone(ctx, task, list, done) {
    if (task.done === done) return { ok: true, message: done ? "Already done" : "Already open", task };
    if (!list.capabilities.complete) throw new HttpError(400, "unsupported", `${list.name} items can't be checked off`);
    const uid = task.id.slice(`home_assistant:${list.listId}:`.length);
    return update(
      ctx,
      list.listId,
      list.name,
      uid,
      { status: done ? "completed" : "needs_action" },
      `${done ? "Check off" : "Reopen"} “${task.title}” on ${list.name}`,
    );
  },

  async runInverse(ctx, op) {
    const conn = haConn();
    const entity = String(op.entity);
    if (!/^todo\.[a-z0-9_]+$/.test(entity)) throw new HttpError(409, "not_undoable", "That change can't be undone anymore.");
    if (op.op === "ha.remove") {
      const uid = String(op.uid);
      await HomeAssistantClient.callService(conn, "todo", "remove_item", { entity_id: entity, item: uid });
      if ((await items(conn, entity, true)).some((i) => i.uid === uid))
        throw new UpstreamError("Home Assistant", "bad_response", "Home Assistant did not confirm the removal");
      await afterWrite(entity);
      return { target: taskId("home_assistant", entity, uid), label: `Remove “${String(op.summary)}”`, inverse: null };
    }
    if (op.op === "ha.update") {
      const uid = String(op.uid);
      const set = op.set as HaFields;
      const before = (await items(conn, entity, true)).find((i) => i.uid === uid);
      if (!before) throw new HttpError(404, "gone", "That item isn't in Home Assistant anymore.");
      await callUpdate(conn, entity, uid, set);
      await readback(conn, entity, uid, set);
      await afterWrite(entity);
      return {
        target: taskId("home_assistant", entity, uid),
        label: `Undo change to “${before.summary}”`,
        inverse: { op: "ha.update", entity, uid, set: fieldsOf(before, set) },
      };
    }
    throw new HttpError(409, "not_undoable", "That change can't be undone anymore.");
  },
};
