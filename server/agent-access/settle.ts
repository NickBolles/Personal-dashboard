import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { HttpError } from "@/server/http/errors";
import { audit } from "@/server/audit";
import { notify } from "@/server/notifications";
import { detectSensitivity } from "@/server/ai/rules";
import { maskAccountNumbers } from "@/lib/ai-redact";
import { withVia } from "@/server/work/actor";
import { event, latestPacket, ownedItem, recordOp, validationsOf, type OpOut } from "@/server/work/store";
import { settleGate } from "@/server/work/lifecycle";
import { recordRunEvent, resolveRun } from "@/server/work/run-events";
import { noteRunProgress } from "@/server/notifications/live-progress";
import { getAgentSettings } from "@/server/agents/routing";
import { activeScheduledRunFor } from "@/server/agents/schedules";
import { agentSelfSettleOn } from "@/lib/agents";
import { agentSettleCheck, agentSettleReason, effectiveAgentSettle } from "@/lib/agent-settle";
import { PENDING_STATES } from "@/lib/cw-decisions";
import { isClosed, parseGithubUrl, type WorkStatus, type WorkValidation } from "@/lib/work";
import { agentItems } from "./visibility";
import type { AgentPrincipal } from "./tokens";

/**
 * D-66: an agent settles its own finished work (docs/agent-tools.md "Settling your own work"). The rules are
 * pure (lib/agent-settle.ts); this loads the facts, settles in one transaction and leaves the owner a one-click
 * Undo: a `settle` work op (Activity, Today "Settled automatically", 7 days) that reopens the item to its previous
 * status. Settled items carry settledKind "agent" and the reason "Settled by @profile: <summary>".
 */

export type SettleEvidence = { prUrl?: string; verification?: string; note?: string };
export type AgentSettleInput = { itemId: string; runId?: string; summary: string; evidence?: SettleEvidence };
export type AgentSettleResult = {
  itemId: string;
  title: string;
  status: "settled";
  from: WorkStatus;
  runRef: string | null;
  undoOpId: string | null;
  note: string;
};

const ACTIVE_RUN_STATES = new Set(["running", "waiting"]);
const one = (s: string) => s.replace(/\s+/g, " ").trim();
/** Push bodies leave Atlas (push services): credential-like text is never sent, account numbers are masked (as cw-push). */
const pushSafe = (text: string, fallback: string, max: number) =>
  detectSensitivity(text) === "credentials" ? fallback : maskAccountNumbers(one(text)).slice(0, max);

function normaliseEvidence(e: SettleEvidence | undefined): { prUrl: string | null; verification: string | null; note: string | null } {
  let prUrl: string | null = null;
  if (e?.prUrl?.trim()) {
    const gh = parseGithubUrl(e.prUrl.trim());
    if (!gh || gh.kind !== "pull") throw new HttpError(400, "pr_url", "evidence.prUrl must be a GitHub pull request URL");
    prUrl = gh.url;
  }
  return { prUrl, verification: e?.verification?.trim() ? one(e.verification) : null, note: e?.note?.trim() ? one(e.note) : null };
}

function evidenceText(e: ReturnType<typeof normaliseEvidence>) {
  return [e.prUrl ? `PR ${e.prUrl}` : null, e.verification ? `verified: ${e.verification}` : null, e.note ? `note: ${e.note}` : null]
    .filter(Boolean)
    .join(" · ");
}

/** Settle `itemId` for the agent, or throw the refusal (HttpError with the rule's code). */
export function agentSettle(agent: AgentPrincipal, input: AgentSettleInput, correlationId: string, now = new Date()): AgentSettleResult {
  return withVia(agent.via, () => settleInner(agent, input, correlationId, now));
}

function settleInner(agent: AgentPrincipal, input: AgentSettleInput, correlationId: string, now: Date): AgentSettleResult {
  const userId = agent.user.id;
  // Both entry points (jarvis_settle, jarvis_run_update settle) need what a direct settle needs: the work.write
  // scope, and no scheduled run of this profile in flight (its writes go through the area's autonomy policy).
  if (!agent.scopes.includes("work.write")) throw new HttpError(403, "forbidden", "Settling needs the work.write scope");
  if (activeScheduledRunFor(userId, agent.profile))
    throw new HttpError(
      409,
      "scheduled_run",
      "A scheduled run for this agent is active, so direct writes are off. List it in the jarvis-proposals block instead.",
    );
  const { items, byId } = agentItems(userId);
  const item = byId.get(input.itemId);
  // Hidden (AI-excluded, archived) and unknown ids answer the same.
  if (!item) throw new HttpError(404, "not_found", "That item isn't available to agents");
  const evidence = normaliseEvidence(input.evidence);
  const summary = one(input.summary ?? "");
  const db = getDb();

  let area = item;
  for (let n = 0; area.parentId && n < 100; n++) {
    const up = byId.get(area.parentId);
    if (!up) break;
    area = up;
  }

  const result = db.transaction(
    (tx) => {
      const row = ownedItem(userId, item.id, tx);
      const runs = tx
        .select()
        .from(schema.agentRuns)
        .where(and(eq(schema.agentRuns.userId, userId), eq(schema.agentRuns.itemId, item.id)))
        .all();
      const mine = (r: (typeof runs)[number]) => r.profile === agent.profile || (!!r.tokenId && r.tokenId === agent.tokenId);
      let run: (typeof runs)[number] | null = null;
      if (input.runId) {
        const resolved = resolveRun(userId, input.runId, tx);
        if (resolved.itemId !== item.id) throw new HttpError(409, "run_item", "That run is on another item");
        run = runs.find((r) => r.id === resolved.id) ?? null;
        if (!run || !mine(run)) throw new HttpError(404, "not_found", "No run with that id for this agent");
      } else run = runs.filter(mine).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;

      const pending = tx
        .select({ id: schema.decisions.id })
        .from(schema.decisions)
        .where(and(eq(schema.decisions.userId, userId), eq(schema.decisions.itemId, item.id), inArray(schema.decisions.state, [...PENDING_STATES])))
        .all().length;
      // The item's decision JSON is the projection of its head D-n row; a legacy one without a row still counts.
      const openDecisions = pending || (row.decision ? 1 : 0);
      const openChildren = items.filter(
        (c) => c.parentId === item.id && c.kind !== "note" && c.kind !== "conversation" && !c.archived && !isClosed(c.status),
      ).length;
      const gate = settleGate(latestPacket(item.id, tx), validationsOf(item.id, tx) as { status: WorkValidation["status"] }[]);
      const assignee = row.assignee ?? null;
      const check = agentSettleCheck({
        policyOn: agentSelfSettleOn(getAgentSettings()),
        areaMode: effectiveAgentSettle(area),
        kind: row.kind,
        isTopLevel: row.parentId === null,
        status: row.status as WorkStatus,
        openDecisions,
        ownRun: !!run,
        assignedToOtherAgent: !!assignee && assignee.startsWith("agent:") && assignee !== agent.via,
        otherActiveRun: runs.some((r) => r.profile !== agent.profile && ACTIVE_RUN_STATES.has(r.state)),
        gateAllowed: gate.allowed,
        gateReason: gate.reason,
        openChildren,
        summary,
        hasEvidence: !!(evidence.prUrl || evidence.verification || evidence.note),
      });
      if (!check.ok) throw new HttpError(check.status, check.code, check.message);

      const at = now.toISOString();
      const settledReason = agentSettleReason(agent.profile, summary);
      const ev = evidenceText(evidence);
      tx.update(schema.workItems)
        .set({ status: "settled", settledKind: "agent", settledReason, completedAt: at, updatedAt: at, updatedVia: agent.via })
        .where(eq(schema.workItems.id, item.id))
        .run();
      event(tx, item.id, userId, { kind: "status", from: row.status, to: "settled", reason: (ev ? `${settledReason} — ${ev}` : settledReason).slice(0, 1000) });
      const out: OpOut = {};
      recordOp(tx, userId, item.id, "settle", { fromStatus: row.status, by: agent.profile, runId: run?.id ?? null, summary, evidence }, out);
      if (run)
        recordRunEvent(tx, {
          userId,
          runId: run.id,
          type: "progress",
          summary: `Settled “${row.title}”`.slice(0, 300),
          payload: { settled: true },
          via: agent.via,
        });
      return { from: row.status as WorkStatus, title: row.title, run, opId: out.op?.id ?? null };
    },
    { behavior: "immediate" },
  );

  if (result.run) noteRunProgress(result.run.id);
  audit({
    actor: agent.via,
    action: "work.status",
    source: "agent",
    sourceRecord: item.id,
    result: "ok",
    correlationId,
    detail: { from: result.from, to: "settled", agentSettle: true, run: result.run?.id ?? null },
  });
  // The owner's inbox (and updates feed): who settled what, one tap to the item where Undo/Reopen live.
  notify(
    {
      type: "work.agent_settled",
      category: "hermes_complete",
      severity: "info",
      title: `@${agent.profile} settled “${pushSafe(result.title, "an item", 160)}”`,
      body: `${pushSafe(summary, "Open Atlas to see the summary.", 160)} · Undo from Activity or Today within 7 days.`,
      source: "jarvis",
      deepLink: `/areas?item=${encodeURIComponent(item.id)}`,
      dedupeKey: `work:agent-settled:${result.opId ?? item.id}`,
    },
    userId,
  );
  const ref = result.run?.seq ? `R-${result.run.seq}` : null;
  return {
    itemId: item.id,
    title: result.title,
    status: "settled",
    from: result.from,
    runRef: ref,
    undoOpId: result.opId,
    note: "Settled. The owner sees it in Activity and Today and can undo it in one tap for 7 days.",
  };
}
