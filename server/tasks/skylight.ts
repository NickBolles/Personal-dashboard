import "server-only";
import { eq } from "drizzle-orm";
import type { NextAction } from "@/lib/contracts";
import { can } from "@/server/access";
import { getDb, schema } from "@/server/db";
import { HttpError } from "@/server/http/errors";
import { processSingleton } from "@/server/singleton";
import { resolveIntegration } from "@/integrations/store";
import { skylightWritable } from "@/integrations/skylight/adapter";
import { performSkylightWrite } from "@/server/skylight-writes";
import type { SkylightWriteOp } from "@/lib/skylight-write";
import { NO_CAPABILITIES, taskId, taskListId, type TaskCapabilities, type TaskList, type TaskWriteResult, type UnifiedTask } from "@/lib/tasks";
import { readOnly, type TaskCtx, type TaskProviderAdapter, type TaskUser } from "./types";

/**
 * Skylight chores + lists through the existing direct connection (integrations/skylight/*). Reads use the source
 * snapshot (refreshed first when older than FRESH_MS, one refresh in flight at a time); writes use the same ops,
 * 12/min limiter, completion-body rules (series id in the path, occurrence in the body, no category_id for an
 * assigned chore), skylight_writes Undo and `skylight.write` audit as the Skylight page.
 */
const CHORES = "chores";
const FRESH_MS = 5 * 60_000;
const inflight = processSingleton("tasks_skylight_refresh", () => ({ p: null as Promise<unknown> | null }));

type SkyList = { id: string; label: string; kind?: string };
type SkyExtra = {
  lists?: SkyList[];
  listItems?: NextAction[];
  members?: { id: string; name: string }[];
  mine?: string[];
  writable?: boolean;
  health?: { ok?: boolean; failed?: string[] };
};

async function snapshot(opts: { fresh?: boolean } = {}) {
  const { cachedSource, refreshSource } = await import("@/server/sources");
  let r = cachedSource("skylight");
  const age = r.status.fetchedAt ? Date.now() - Date.parse(r.status.fetchedAt) : Infinity;
  if ((opts.fresh || !r.data || age > FRESH_MS) && r.status.state !== "unconfigured" && r.status.state !== "disabled") {
    inflight.p ??= refreshSource("skylight").finally(() => (inflight.p = null));
    await inflight.p.catch(() => undefined);
    r = cachedSource("skylight");
  }
  if (!r.data) throw new HttpError(503, "unavailable", r.status.error ? `Skylight isn't readable right now: ${r.status.error}` : "Skylight has no data yet");
  const extra = (r.data.extra ?? {}) as SkyExtra;
  // A failed refresh keeps the last snapshot (state error/unauthorized), and a partial read names what failed:
  // both are reported in `sources` so an agent doesn't take a missing task for a missing one upstream.
  const problems = [
    ...(r.status.state === "error" || r.status.state === "unauthorized" ? [`last sync failed (${(r.status.error ?? r.status.state).slice(0, 120)})`] : []),
    ...(extra.health?.failed ?? []).map((f) => `Skylight ${f}`),
  ];
  return { data: r.data, asOf: r.status.fetchedAt, extra, problems };
}

function writeState(user: TaskUser): { ok: boolean; reason?: string } {
  const cfg = resolveIntegration("skylight").config;
  if (cfg.mode !== "direct")
    return { ok: false, reason: "Skylight is read through Hermes; changes need the direct connection (Settings → Connections → Skylight)." };
  if (!skylightWritable()) return { ok: false, reason: "Skylight changes are off in Settings → Connections → Skylight." };
  if (!can(user, "skylight.write")) return { ok: false, reason: "No permission to change Skylight." };
  return { ok: true };
}

const CHORE_CAPS: TaskCapabilities = { ...NO_CAPABILITIES, due: true, assign: true, complete: true, uncomplete: true, undo: true };
const LIST_CAPS: TaskCapabilities = { ...NO_CAPABILITIES, create: true, complete: true, uncomplete: true, undo: true };

function toTask(a: NextAction, listId: string, listName: string): UnifiedTask | null {
  // Hermes-mode chores carry no write target: they are listed (read-only) under their source id.
  const ref = a.skylight;
  const itemId = !ref ? a.sourceId : ref.kind === "chore" ? ref.choreId : ref.itemId;
  if (!/^[^\s]{1,200}$/.test(itemId)) return null;
  const due = ref?.kind === "chore" && ref.startDate && !ref.startTime ? ref.startDate : undefined;
  return {
    id: taskId("skylight", listId, itemId),
    provider: "skylight",
    listId,
    listName,
    title: a.title,
    ...(a.dueAt ? { due: a.dueIsDate ? a.dueAt.slice(0, 10) : a.dueAt } : due ? { due } : {}),
    status: a.status === "completed" ? "completed" : a.status === "skipped" ? "skipped" : "open",
    done: a.status === "completed",
    ...(ref?.kind === "chore" && ref.completedOn ? { completedAt: ref.completedOn } : {}),
    ...(a.assignee ? { assignee: a.assignee } : {}),
    ...(ref?.kind === "chore" && ref.recurring ? { recurring: true } : {}),
    updatedAt: a.updatedAt,
    href: "/skylight",
  };
}

function choreAction(data: { actions: NextAction[] }, itemId: string) {
  const a = data.actions.find((x) => x.skylight?.kind === "chore" && x.skylight.choreId === itemId);
  if (!a || a.skylight?.kind !== "chore") throw new HttpError(404, "not_found", "No Skylight chore with that id (refresh with jarvis_tasks_search)");
  return { a, ref: a.skylight };
}

function listAction(extra: SkyExtra, listId: string, itemId: string) {
  const a = (extra.listItems ?? []).find((x) => x.skylight?.kind === "list_item" && x.skylight.listId === listId && x.skylight.itemId === itemId);
  if (!a || a.skylight?.kind !== "list_item") throw new HttpError(404, "not_found", "No Skylight list item with that id (refresh with jarvis_tasks_search)");
  return { a, ref: a.skylight };
}

async function write(ctx: TaskCtx, op: SkylightWriteOp, find: () => Promise<UnifiedTask | undefined>): Promise<TaskWriteResult> {
  const r = await performSkylightWrite(op, ctx.user, ctx.correlationId);
  return {
    ok: true,
    message: `${r.message} in Skylight`,
    task: await find().catch(() => undefined),
    ...(r.undoable ? { undoId: `skylight:${r.writeId}` } : {}),
  };
}

async function findTask(listId: string, itemId: string) {
  const { data, extra } = await snapshot();
  const pool = listId === CHORES ? data.actions : (extra.listItems ?? []);
  const a = pool.find((x) => (x.skylight?.kind === "chore" ? x.skylight.choreId : x.skylight?.kind === "list_item" ? x.skylight.itemId : null) === itemId);
  const name = listId === CHORES ? "Chores" : ((extra.lists ?? []).find((l) => l.id === listId)?.label ?? "List");
  return a ? (toTask(a, listId, name) ?? undefined) : undefined;
}

export const skylightTasks: TaskProviderAdapter = {
  id: "skylight",
  readable: (user) => resolveIntegration("skylight").enabled && can(user, "skylight.view"),

  async lists(ctx) {
    const { data, extra } = await snapshot();
    const w = writeState(ctx.user);
    const caps = (c: TaskCapabilities) => (w.ok ? c : readOnly(c));
    const openChores = data.actions.filter((a) => a.status === "open" && a.skylight?.kind === "chore").length;
    const lists: TaskList[] = [
      {
        id: taskListId("skylight", CHORES),
        provider: "skylight",
        listId: CHORES,
        name: "Chores",
        kind: "chores",
        open: openChores,
        capabilities: caps(CHORE_CAPS),
        ...(w.ok ? {} : { readOnlyReason: w.reason }),
      },
    ];
    for (const l of extra.lists ?? []) {
      const open = (extra.listItems ?? []).filter((a) => a.skylight?.kind === "list_item" && a.skylight.listId === l.id && a.status === "open").length;
      lists.push({
        id: taskListId("skylight", l.id),
        provider: "skylight",
        listId: l.id,
        name: l.label,
        kind: "list",
        open,
        capabilities: caps(LIST_CAPS),
        ...(w.ok ? {} : { readOnlyReason: w.reason }),
      });
    }
    return lists;
  },

  async read(_ctx, { listId, includeDone }) {
    const { data, extra, asOf, problems } = await snapshot();
    const out: UnifiedTask[] = [];
    if (!listId || listId === CHORES)
      for (const a of data.actions) {
        if (a.skylight && a.skylight.kind !== "chore") continue;
        const t = toTask(a, CHORES, "Chores");
        if (t && (includeDone || t.status === "open")) out.push(t);
      }
    const names = new Map((extra.lists ?? []).map((l) => [l.id, l.label]));
    for (const a of extra.listItems ?? []) {
      if (a.skylight?.kind !== "list_item" || (listId && a.skylight.listId !== listId)) continue;
      const t = toTask(a, a.skylight.listId, names.get(a.skylight.listId) ?? a.skylight.listLabel);
      if (t && (includeDone || t.status === "open")) out.push(t);
    }
    return { tasks: out, asOf, ...(problems.length ? { failed: problems } : {}) };
  },

  async create(ctx, list, input) {
    if (list.listId === CHORES || !list.capabilities.create)
      throw new HttpError(
        400,
        "unsupported",
        "Skylight chores can't be created from Atlas yet: add it to a Skylight list or an Atlas/Home Assistant to-do list",
      );
    if (input.notes || input.due) throw new HttpError(400, "unsupported", "Skylight list items have only a title (no notes or due date)");
    const op: SkylightWriteOp = { op: "list.add", listId: list.listId, listLabel: list.name.slice(0, 200), label: input.title };
    const r = await performSkylightWrite(op, ctx.user, ctx.correlationId);
    const row = getDb().select({ target: schema.skylightWrites.target }).from(schema.skylightWrites).where(eq(schema.skylightWrites.id, r.writeId)).get();
    const task = row ? await findTask(list.listId, row.target).catch(() => undefined) : undefined;
    return { ok: true, message: `Added to ${list.name} in Skylight`, ...(task ? { task } : {}), ...(r.undoable ? { undoId: `skylight:${r.writeId}` } : {}) };
  },

  async update(ctx, task, list, input) {
    if (input.title !== undefined || input.notes !== undefined)
      throw new HttpError(400, "unsupported", "Renaming or adding notes isn't supported for Skylight from Atlas");
    if (list.listId !== CHORES) throw new HttpError(400, "unsupported", "Skylight list items only support check / uncheck");
    if (input.due !== undefined && input.assignee !== undefined) throw new HttpError(400, "validation", "Change the due date and the assignee in two calls");
    const { data, extra } = await snapshot();
    const itemId = task.id.slice(`skylight:${CHORES}:`.length);
    const { a, ref } = choreAction(data, itemId);
    if (input.due !== undefined) {
      if (ref.recurring || /-\d{4}-\d{2}-\d{2}/.test(ref.choreId)) throw new HttpError(409, "recurring", "Move recurring chores in Skylight for now");
      if (input.due.includes("T")) throw new HttpError(400, "unsupported", "Skylight chores take a date only (YYYY-MM-DD)");
      const previousStart = ref.startDate ?? (a.dueAt ? a.dueAt.slice(0, 10) : undefined);
      if (!previousStart) throw new HttpError(400, "unsupported", "That chore has no date to move");
      return write(ctx, { op: "chore.reschedule", choreId: ref.choreId, title: a.title.slice(0, 500), start: input.due, previousStart }, () =>
        findTask(CHORES, itemId),
      );
    }
    const who = input.assignee!.trim();
    if (ref.recurring || ref.choreId.includes("-")) throw new HttpError(409, "recurring", "Reassign recurring chores in Skylight for now");
    let to: string | undefined;
    if (!/^(me|mine|myself)$/i.test(who)) {
      const m = (extra.members ?? []).find((x) => x.id === who || x.name.toLowerCase() === who.toLowerCase());
      if (!m)
        throw new HttpError(400, "unknown_member", `No Skylight member "${who}". Members: ${(extra.members ?? []).map((x) => x.name).join(", ") || "none"}`);
      to = m.id;
    }
    return write(
      ctx,
      { op: "chore.claim", choreId: ref.choreId, title: a.title.slice(0, 500), fromCategoryId: ref.categoryId ?? null, ...(to ? { toCategoryId: to } : {}) },
      () => findTask(CHORES, itemId),
    );
  },

  async setDone(ctx, task, list, done) {
    if (task.done === done && task.status !== "skipped") return { ok: true, message: done ? "Already done" : "Already open", task };
    const { data, extra } = await snapshot();
    if (list.listId === CHORES) {
      const itemId = task.id.slice(`skylight:${CHORES}:`.length);
      const { a, ref } = choreAction(data, itemId);
      const chore = {
        choreId: ref.choreId,
        title: a.title.slice(0, 500),
        ...(ref.instanceDate ? { instanceDate: ref.instanceDate } : {}),
        ...(ref.instanceTime ? { instanceTime: ref.instanceTime } : {}),
        categoryId: ref.categoryId,
        ...(ref.upForGrabs ? { upForGrabs: true } : {}),
      };
      const op: SkylightWriteOp = done
        ? { op: "chore.complete", ...chore }
        : { op: "chore.reopen", ...chore, previousStatus: task.status === "skipped" ? "skipped" : "completed" };
      return write(ctx, op, () => findTask(CHORES, itemId));
    }
    const itemId = task.id.slice(`skylight:${list.listId}:`.length);
    const { a, ref } = listAction(extra, list.listId, itemId);
    const base = { listId: ref.listId, listLabel: ref.listLabel.slice(0, 200), itemId: ref.itemId, label: a.title.slice(0, 500) };
    return write(ctx, done ? { op: "list.check", ...base } : { op: "list.uncheck", ...base }, () => findTask(list.listId, itemId));
  },
};
