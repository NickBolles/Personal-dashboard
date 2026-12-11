import "server-only";
import { and, eq, isNull, gt, or } from "drizzle-orm";
import type { NextAction, PrimaryActionKind } from "@/lib/contracts";
import { iso, localDate, addDays, MINUTE, DAY } from "@/lib/time";
import { getDb, schema } from "@/server/db";
import { audit } from "@/server/audit";
import { newId } from "@/server/crypto";
import { agentProfileOf, currentVia } from "@/server/work/actor";
import { HttpError, UpstreamError } from "@/server/http/errors";
import { resolveIntegration } from "@/integrations/store";
import { runChecks } from "@/integrations/testing";
import { baseAction, classifyDateOnly, classifyInstant } from "@/integrations/actions";
import type { AdapterContext, SourceAdapter } from "@/integrations/types";
import { GoogleTasksClient } from "./google";
import { haConn, HomeAssistantClient } from "@/integrations/home-assistant/client";

const STALE = 5 * MINUTE;

type Provider = "google_tasks" | "home_assistant" | "jarvis";

function provider(): Provider {
  return (resolveIntegration("todos").config.provider as Provider) || "google_tasks";
}

export type TodoItem = {
  id: string;
  title: string;
  notes?: string;
  /** date-only (YYYY-MM-DD) or ISO instant */
  due?: string;
  completed: boolean;
  completedAt?: string;
  updatedAt?: string;
  url?: string;
  /** Source chip text: "Google Tasks · <list>", "Home Assistant · <list>", "Atlas". */
  sourceLabel?: string;
  provenance?: NextAction["provenance"];
};

function toAction(t: TodoItem, ctx: AdapterContext): NextAction {
  const dateOnly = t.due && /^\d{4}-\d{2}-\d{2}$/.test(t.due);
  const { reason, dueAt } = t.due
    ? dateOnly
      ? classifyDateOnly(t.due, ctx)
      : { reason: classifyInstant(t.due, ctx), dueAt: t.due }
    : { reason: "upcoming" as const, dueAt: undefined };
  return baseAction("todos", t.id, ctx, STALE, {
    title: t.title || "(untitled)",
    detail: t.notes?.slice(0, 140),
    status: t.completed ? "completed" : "open",
    priorityReason: reason,
    dueAt,
    dueIsDate: Boolean(dateOnly),
    updatedAt: t.completedAt ?? t.updatedAt ?? iso(ctx.now),
    ...(t.completed && t.completedAt ? { completedAt: t.completedAt } : {}),
    href: `/todos#todo-${encodeURIComponent(t.id)}`,
    sourceLabel: t.sourceLabel,
    ...(t.provenance ? { provenance: t.provenance } : {}),
    primaryAction: t.completed ? undefined : { kind: "complete", label: "Done" },
    secondaryActions: t.completed ? [] : ["snooze"],
  });
}

// --- providers ---

async function listGoogle(ctx: AdapterContext): Promise<TodoItem[]> {
  const [tasks, label] = await Promise.all([GoogleTasksClient.tasks({ completedMin: iso(ctx.now.getTime() - DAY) }), googleListLabel()]);
  return tasks
    .filter((t) => !t.deleted && (t.status === "needsAction" || t.completed))
    .map((t) => ({
      id: t.id,
      title: t.title,
      notes: t.notes,
      // Google Tasks stores only the date part of `due` (time is always 00:00Z).
      due: t.due ? t.due.slice(0, 10) : undefined,
      completed: t.status === "completed",
      completedAt: t.completed,
      updatedAt: t.updated,
      url: t.webViewLink,
      sourceLabel: label,
    }));
}

/** "Google Tasks · <list name>"; the list name is looked up once per process. */
const listNames = new Map<string, string>();
async function googleListLabel(): Promise<string> {
  const id = resolveIntegration("todos").config.taskListId || "@default";
  if (!listNames.has(id)) {
    const lists = await GoogleTasksClient.lists().catch(() => [] as { id: string; title: string }[]);
    const hit = id === "@default" ? lists[0] : lists.find((l) => l.id === id);
    if (hit) listNames.set(id, hit.title);
  }
  const name = listNames.get(id);
  return name ? `Google Tasks · ${name}` : "Google Tasks";
}

/** Home Assistant keeps every completed item forever: "Completed recently" shows the last 14 days. */
export const HA_COMPLETED_DAYS = 14;

/**
 * Completed HA items whose completion time is older than the window are dropped. A due date says
 * nothing about when an item was completed, so completions without a `completed` stamp always stay.
 */
export function recentHaItem(i: { status?: string; completed?: string | null; due?: string | null }, now: Date): boolean {
  if (i.status !== "completed") return true;
  const when = i.completed;
  if (!when) return true;
  const t = Date.parse(when);
  return Number.isNaN(t) || t >= now.getTime() - HA_COMPLETED_DAYS * DAY;
}

async function listHa(ctx: AdapterContext): Promise<TodoItem[]> {
  const entity = resolveIntegration("todos").config.haEntityId;
  if (!entity) throw new UpstreamError("Home Assistant", "unsupported", "Choose a to-do entity");
  const items = (await HomeAssistantClient.todoItems(haConn(), entity)).filter((i) => recentHaItem(i, ctx.now));
  return items.map((i) => ({
    id: i.uid,
    title: i.summary,
    notes: i.description,
    due: i.due,
    completed: i.status === "completed",
    completedAt: i.completed,
    sourceLabel: `Home Assistant · ${entity.replace(/^todo\./, "").replace(/_/g, " ")}`,
  }));
}

function listLocal(ctx: AdapterContext): TodoItem[] {
  const since = iso(ctx.now.getTime() - DAY);
  return getDb()
    .select()
    .from(schema.localTodos)
    .where(or(isNull(schema.localTodos.completedAt), gt(schema.localTodos.completedAt, since)))
    .all()
    .map((t) => ({
      id: t.id,
      title: t.title,
      notes: t.notes ?? undefined,
      due: t.dueAt ?? undefined,
      completed: Boolean(t.completedAt),
      completedAt: t.completedAt ?? undefined,
      updatedAt: t.updatedAt,
      sourceLabel: "Atlas",
      ...(t.createdVia ? { provenance: { via: t.createdVia, ...(agentProfileOf(t.createdVia) ? { agent: agentProfileOf(t.createdVia)! } : {}) } } : {}),
    }));
}

export async function listTodos(ctx: AdapterContext): Promise<TodoItem[]> {
  switch (provider()) {
    case "google_tasks":
      return listGoogle(ctx);
    case "home_assistant":
      return listHa(ctx);
    case "jarvis":
      return listLocal(ctx);
  }
}

export function createLocalTodo(input: { title: string; notes?: string; due?: string }) {
  if (provider() !== "jarvis") throw new HttpError(409, "not_canonical", "Todos are owned by another provider");
  const id = newId("todo");
  getDb().insert(schema.localTodos).values({ id, title: input.title, notes: input.notes, dueAt: input.due, createdVia: currentVia() }).run();
  return id;
}

function tomorrow(tz: string) {
  return addDays(localDate(Date.now(), tz), 1);
}

async function mutate(id: string, kind: PrimaryActionKind, opts: { until?: string; timezone: string }) {
  const snoozeDate = opts.until ?? tomorrow(opts.timezone);
  switch (provider()) {
    case "google_tasks": {
      if (kind === "complete") await GoogleTasksClient.patch(id, { status: "completed" });
      else await GoogleTasksClient.patch(id, { due: `${snoozeDate}T00:00:00.000Z` });
      // Readback before reporting success.
      const after = await GoogleTasksClient.get(id);
      if (kind === "complete" && after.status !== "completed") throw new UpstreamError("Google Tasks", "bad_response", "Google did not confirm completion");
      if (kind === "snooze" && after.due?.slice(0, 10) !== snoozeDate)
        throw new UpstreamError("Google Tasks", "bad_response", "Google did not confirm the new due date");
      return;
    }
    case "home_assistant": {
      const entity = resolveIntegration("todos").config.haEntityId;
      const conn = haConn();
      await HomeAssistantClient.callService(conn, "todo", "update_item", {
        entity_id: entity,
        item: id,
        ...(kind === "complete" ? { status: "completed" } : { due_date: snoozeDate }),
      });
      const items = await HomeAssistantClient.todoItems(conn, entity);
      const after = items.find((i) => i.uid === id);
      if (!after) throw new UpstreamError("Home Assistant", "not_found", "Item disappeared");
      if (kind === "complete" && after.status !== "completed")
        throw new UpstreamError("Home Assistant", "bad_response", "Home Assistant did not confirm completion");
      if (kind === "snooze" && after.due !== snoozeDate)
        throw new UpstreamError("Home Assistant", "bad_response", "Home Assistant did not confirm the new due date");
      return;
    }
    case "jarvis": {
      const now = new Date().toISOString();
      const res = getDb()
        .update(schema.localTodos)
        .set(kind === "complete" ? { completedAt: now, updatedAt: now } : { dueAt: snoozeDate, updatedAt: now })
        .where(and(eq(schema.localTodos.id, id)))
        .run();
      if (!res.changes) throw new HttpError(404, "not_found", "Todo not found");
    }
  }
}

export const todosAdapter: SourceAdapter = {
  source: "todos",
  staleAfterMs: STALE,
  async fetch(ctx) {
    const items = await listTodos(ctx);
    return { actions: items.map((t) => toAction(t, ctx)), extra: { provider: provider(), items } };
  },
  async act(sourceId, kind, opts) {
    if (kind !== "complete" && kind !== "snooze") throw new HttpError(400, "unsupported", "Unsupported action");
    const tz = (await import("@/server/settings")).getPreferences().timezone;
    try {
      await mutate(sourceId, kind, { until: opts.until, timezone: tz });
      audit({
        actor: opts.actor,
        action: `todos.${kind}`,
        source: "todos",
        sourceRecord: sourceId,
        result: "ok",
        correlationId: opts.correlationId,
        detail: { until: opts.until },
      });
    } catch (err) {
      audit({
        actor: opts.actor,
        action: `todos.${kind}`,
        source: "todos",
        sourceRecord: sourceId,
        result: "error",
        correlationId: opts.correlationId,
        detail: { error: (err as Error).message },
      });
      throw err;
    }
    return { ok: true, message: kind === "complete" ? "Marked done" : "Snoozed" };
  },
  async test() {
    const p = provider();
    let lists: { id: string; title: string }[] = [];
    if (p === "jarvis") {
      return runChecks([{ name: "Built-in list", run: async () => "Todos are stored in Atlas" }]);
    }
    if (p === "home_assistant") {
      return runChecks([
        {
          name: "Read to-do entity",
          run: async () => {
            const { adapterContext } = await import("@/server/sources");
            const items = await listHa(adapterContext());
            return `${items.filter((i) => !i.completed).length} open items`;
          },
        },
      ]);
    }
    return runChecks(
      [
        {
          name: "Refresh Google access token",
          run: async () => {
            await (await import("./google")).accessToken();
            return "Token OK";
          },
        },
        {
          name: "List task lists",
          run: async () => {
            lists = await GoogleTasksClient.lists();
            return `${lists.length} lists: ${lists.map((l) => l.title).join(", ")}`;
          },
        },
        {
          name: "Read tasks",
          run: async () => {
            const t = await GoogleTasksClient.tasks();
            return `${t.filter((x) => x.status === "needsAction").length} open tasks`;
          },
        },
      ],
      () => [
        {
          field: "taskListId",
          label: "Task list",
          options: [{ value: "@default", label: "Default list" }, ...lists.map((l) => ({ value: l.id, label: l.title }))],
        },
      ],
    );
  },
};

/**
 * Smart-UI undo: reopen a todo Atlas completed (or "dropped"). Readback
 * before reporting success, like every other todo write.
 */
export async function reopenTodo(id: string, opts: { actor: string; correlationId: string }) {
  try {
    switch (provider()) {
      case "google_tasks": {
        await GoogleTasksClient.patch(id, { status: "needsAction" });
        const after = await GoogleTasksClient.get(id);
        if (after.status !== "needsAction") throw new UpstreamError("Google Tasks", "bad_response", "Google did not confirm the reopen");
        break;
      }
      case "home_assistant": {
        const entity = resolveIntegration("todos").config.haEntityId;
        const conn = haConn();
        await HomeAssistantClient.callService(conn, "todo", "update_item", { entity_id: entity, item: id, status: "needs_action" });
        const after = (await HomeAssistantClient.todoItems(conn, entity)).find((i) => i.uid === id);
        if (!after || after.status === "completed") throw new UpstreamError("Home Assistant", "bad_response", "Home Assistant did not confirm the reopen");
        break;
      }
      case "jarvis": {
        const res = getDb().update(schema.localTodos).set({ completedAt: null, updatedAt: new Date().toISOString() }).where(eq(schema.localTodos.id, id)).run();
        if (!res.changes) throw new HttpError(404, "not_found", "Todo not found");
      }
    }
    audit({ actor: opts.actor, action: "todos.reopen", source: "todos", sourceRecord: id, result: "ok", correlationId: opts.correlationId });
  } catch (err) {
    audit({
      actor: opts.actor,
      action: "todos.reopen",
      source: "todos",
      sourceRecord: id,
      result: "error",
      correlationId: opts.correlationId,
      detail: { error: (err as Error).message },
    });
    throw err;
  }
}

/**
 * "Drop" (owner decision D3): never delete. Complete with readback, record an
 * audited `todos.drop`, and on Atlas-local todos prefix the note so the list shows why.
 */
export async function dropTodo(id: string, note: string | undefined, opts: { actor: string; correlationId: string }) {
  await todosAdapter.act!(id, "complete", { actor: opts.actor, correlationId: opts.correlationId });
  if (provider() === "jarvis") {
    const row = getDb().select().from(schema.localTodos).where(eq(schema.localTodos.id, id)).get();
    if (row) {
      const prefix = `Dropped${note ? `: ${note.slice(0, 300)}` : ""}`;
      getDb()
        .update(schema.localTodos)
        .set({ notes: row.notes ? `${prefix}\n${row.notes}` : prefix })
        .where(eq(schema.localTodos.id, id))
        .run();
    }
  }
  audit({
    actor: opts.actor,
    action: "todos.drop",
    source: "todos",
    sourceRecord: id,
    result: "ok",
    correlationId: opts.correlationId,
    detail: { note: Boolean(note) },
  });
}
