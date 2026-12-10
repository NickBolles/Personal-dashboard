import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/server/db";
import { HttpError } from "@/server/http/errors";
import { sessionAccess } from "@/integrations/hermes/service";
import type { CurrentUser } from "@/server/auth";
import { agentItems } from "./visibility";
import type { ToolDef } from "./tools";
import { APPROVAL_RESPONSE_TOOLS } from "./approval-response";

const tool = <S extends z.ZodType>(t: ToolDef<S>) => t as unknown as ToolDef;
const handle = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9_.:-]+$/);
const note =
  "Cached pending approval metadata only; may already be answered or timed out. Open Atlas to inspect the command. This tool cannot approve, deny or resume a run.";

/**
 * Same durable run projection as Needs you, NOT CW decision rows. Do not call getRun:
 * its reconciliation writes the cache. Read-only inspection must not refresh, resume,
 * retry or deliver anything upstream. MCP itself still records its normal audit event.
 */
export function approvalRuns(user: CurrentUser, runId?: string) {
  const db = getDb();
  const visible = agentItems(user.id).byId;
  // Include archived references: otherwise archiving a task could expose its chat.
  const items = db.select().from(schema.workItems).where(eq(schema.workItems.userId, user.id)).all();
  const hiddenSessions = new Set<string>();
  for (const item of items) {
    if (visible.has(item.id)) continue;
    if (item.sessionId) hiddenSessions.add(item.sessionId);
    if (item.primarySessionId) hiddenSessions.add(item.primarySessionId);
  }
  const links = db
    .select({ itemId: schema.workLinks.itemId, sessionId: schema.workLinks.targetId })
    .from(schema.workLinks)
    .innerJoin(schema.workItems, eq(schema.workLinks.itemId, schema.workItems.id))
    .where(and(eq(schema.workItems.userId, user.id), eq(schema.workLinks.kind, "chat_session")))
    .all();
  for (const link of links) if (link.sessionId && !visible.has(link.itemId)) hiddenSessions.add(link.sessionId);

  const registered = db
    .select({ itemId: schema.agentRuns.itemId, sessionId: schema.agentRuns.hermesSessionId })
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.userId, user.id))
    .all();
  for (const r of registered) if (r.sessionId && !visible.has(r.itemId)) hiddenSessions.add(r.sessionId);

  const sessionVisible = (sessionId: string) => {
    if (sessionAccess(user, sessionId) !== "write") return false;
    const seen = new Set<string>();
    let id: string | null = sessionId;
    while (id && seen.size < 50 && !seen.has(id)) {
      seen.add(id);
      if (hiddenSessions.has(id)) return false;
      const meta = db.select().from(schema.sessionMeta).where(eq(schema.sessionMeta.sessionId, id)).get();
      if (meta?.archived || (meta && meta.userId !== user.id)) return false;
      id = meta?.parentSessionId ?? null;
    }
    return id === null; // cycles and overlong ancestry fail closed
  };
  return (
    db
      .select()
      .from(schema.runs)
      // An exact owner-scoped lookup may inspect live authority regardless of cache freshness.
      // Unbounded enumeration stays cache-only; never fan out upstream discovery.
      .where(and(eq(schema.runs.userId, user.id), ...(runId ? [eq(schema.runs.runId, runId)] : [eq(schema.runs.status, "waiting_for_approval")])))
      .orderBy(asc(schema.runs.startedAt), asc(schema.runs.runId))
      .all()
      .filter((r) => handle.safeParse(r.runId).success && handle.safeParse(r.sessionId).success && sessionVisible(r.sessionId))
  );
}

export function pending(user: CurrentUser, runId?: string) {
  return approvalRuns(user, runId)
    .filter((r) => r.status === "waiting_for_approval")
    .flatMap((r) => {
      // No raw command/description/requestId/choices/extra keys cross this boundary.
      // Arbitrary shell text cannot be made credential-safe with regex redaction alone.
      let payload: unknown;
      try {
        payload = JSON.parse(r.pendingApproval ?? "null");
      } catch {
        return [];
      }
      if (!payload || typeof payload !== "object" || Array.isArray(payload) || !Object.keys(payload).length) return [];
      const timestamp = (value: string | null) => (value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null);
      return [
        {
          runId: r.runId,
          sessionId: r.sessionId,
          status: "waiting_for_approval" as const,
          source: "atlas_cache" as const,
          liveVerified: false,
          contentWithheld: true,
          startedAt: timestamp(r.startedAt),
          lastCheckedAt: timestamp(r.lastCheckedAt),
          href: `/chat/${encodeURIComponent(r.sessionId)}`,
        },
      ];
    });
}

export const APPROVAL_TOOLS: ToolDef[] = [
  ...APPROVAL_RESPONSE_TOOLS,
  tool({
    name: "atlas_list_approvals",
    description: "List cached pending Hermes command approval metadata, oldest first. Commands and payloads are withheld; no approval authority. " + note,
    scope: "approvals.read",
    input: z.object({ limit: z.number().int().min(1).max(50).optional() }).strict(),
    run: ({ limit = 25 }, { agent }) => {
      const rows = pending(agent.user);
      return { approvals: rows.slice(0, limit), hasMore: rows.length > limit, note };
    },
  }),
  tool({
    name: "atlas_get_approval",
    description: "Get cached pending Hermes command approval metadata by runId. Hidden, missing and non-pending approvals all return not_found. " + note,
    scope: "approvals.read",
    input: z.object({ runId: handle }).strict(),
    run: ({ runId }, { agent }) => {
      const approval = pending(agent.user, runId)[0];
      if (!approval) throw new HttpError(404, "not_found", "Pending approval not found");
      return { approval, note };
    },
  }),
];
