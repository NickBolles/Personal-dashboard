import "server-only";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { newId } from "@/server/crypto";
import { audit } from "@/server/audit";
import { HttpError } from "@/server/http/errors";
import { processSingleton } from "@/server/singleton";
import { currentVia } from "@/server/work/actor";
import type { TaskProvider } from "@/lib/tasks";

/**
 * Write log + Undo for Home Assistant and Atlas task writes (Skylight keeps skylight_writes). Each row carries the
 * op that was run and the inverse op Undo runs. Undo window: 24 h for the owner's own writes, 7 days for agent
 * writes (the owner reviews those later, same as agent work ops).
 */
export type LoggedOp = { op: string } & Record<string, unknown>;

export const OWNER_UNDO_MS = 24 * 60 * 60 * 1000;
export const AGENT_UNDO_MS = 7 * OWNER_UNDO_MS;

const WRITES_PER_MIN = 20;
const state = processSingleton("task_write_limits", () => ({ users: new Map<string, number[]>(), undoLocks: new Set<string>() }));

/** Reserve one write for this user (Home Assistant / Atlas; Skylight has its own 12/min limiter). */
export function reserveTaskWrite(userId: string) {
  const now = Date.now();
  const recent = (state.users.get(userId) ?? []).filter((t) => t > now - 60_000);
  if (recent.length >= WRITES_PER_MIN) throw new HttpError(429, "rate_limited", "Too many task changes at once — wait a minute.");
  state.users.set(userId, [...recent, now]);
}

export function __resetTaskWriteLimits() {
  state.users.clear();
  state.undoLocks.clear();
}

export function recordTaskWrite(
  user: { id: string },
  provider: TaskProvider,
  target: string,
  label: string,
  op: LoggedOp,
  inverse: LoggedOp | null,
  opts: { undoOf?: string } = {},
) {
  const row = {
    id: newId(),
    userId: user.id,
    via: currentVia(),
    provider,
    op: op.op,
    target,
    label: label.slice(0, 300),
    payload: JSON.stringify(op),
    inverse: inverse && !opts.undoOf ? JSON.stringify(inverse) : null,
    undoOf: opts.undoOf ?? null,
    at: new Date().toISOString(),
  };
  getDb().insert(schema.taskWrites).values(row).run();
  return row;
}

export function auditTaskWrite(
  user: { id: string },
  provider: TaskProvider,
  target: string,
  op: string,
  result: "ok" | "error",
  correlationId: string,
  detail?: Record<string, unknown>,
) {
  audit({
    actor: currentVia() ?? user.id,
    action: "tasks.write",
    source: provider,
    sourceRecord: target.slice(0, 300),
    result,
    correlationId,
    detail: { op, ...(detail ?? {}) },
  });
}

/**
 * Claim an undoable row: owner's own, not undone, inside the window, not already being undone.
 * Agents may only undo writes made through their own profile. Returns the parsed inverse and a release().
 */
export function claimUndo(id: string, user: { id: string }) {
  const noUndo = () => new HttpError(409, "not_undoable", "That change can't be undone anymore.");
  if (state.undoLocks.has(id)) throw noUndo();
  const row = getDb().select().from(schema.taskWrites).where(eq(schema.taskWrites.id, id)).get();
  const via = currentVia();
  const age = row ? Date.now() - Date.parse(row.at) : NaN;
  const window = row?.via?.startsWith("agent:") ? AGENT_UNDO_MS : OWNER_UNDO_MS;
  if (!row || row.userId !== user.id || row.undoneAt || !row.inverse || !Number.isFinite(age) || age < 0 || age > window) throw noUndo();
  if (via?.startsWith("agent:") && row.via !== via) throw new HttpError(403, "not_yours", "Agents can only undo their own task changes.");
  state.undoLocks.add(id);
  return {
    row,
    inverse: JSON.parse(row.inverse) as LoggedOp,
    release: () => state.undoLocks.delete(id),
  };
}

export function markUndone(id: string, at: string) {
  getDb().update(schema.taskWrites).set({ undoneAt: at }).where(eq(schema.taskWrites.id, id)).run();
}
