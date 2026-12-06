import "server-only";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { getOwner } from "@/server/auth";
import { newId, sha256 } from "@/server/crypto";
import { parseScopes, type AgentScope } from "@/lib/agent-access";
import { HttpError, UpstreamError } from "@/server/http/errors";
import { HermesExecutionClient } from "@/integrations/hermes/client";
import { connForProfile } from "@/server/agents/routing";
import { approvalRuns } from "./approval-tools";
import type { AgentPrincipal } from "./tokens";
import type { ToolDef } from "./tools";

const tool = <S extends z.ZodType>(t: ToolDef<S>) => t as unknown as ToolDef;
const handle = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9_.:-]+$/);
const inspectInput = z.object({ runId: handle, requestId: handle.optional() }).strict();
const responseInput = z.object({ reviewId: handle, fingerprintSha: z.string().regex(/^[a-f0-9]{64}$/), choice: z.enum(["once", "deny"]) }).strict();
const note =
  "The token delegates approval authority; it is not cryptographic proof of a human click. Client confirmation must be tested separately. Never retry an uncertain response or restart the run.";
const REVIEW_SCOPE = "mcp-approval-review-v1";
const ATTEMPT_SCOPE = "mcp-approval-attempt-v1";

// Recheck the persisted grant after awaits too. ToolDef.run is also a protected entrypoint.
function authorize(agent: AgentPrincipal, scope: AgentScope) {
  const row = getDb().select().from(schema.agentTokens).where(eq(schema.agentTokens.id, agent.tokenId)).get();
  if (
    !agent.scopes.includes(scope) ||
    !row ||
    row.revokedAt ||
    row.userId !== agent.user.id ||
    row.userId !== getOwner()?.id ||
    !parseScopes(row.scopes).includes(scope)
  )
    throw new HttpError(403, "forbidden", `This token lacks the ${scope} scope`);
}
function visible(agent: AgentPrincipal, runId: string) {
  const row = approvalRuns(agent.user, runId)[0];
  if (!row) throw new HttpError(404, "not_found", "Pending approval not found");
  return row;
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
// Arbitrary shell text cannot be reliably credential-redacted. Only these exact, argument-free
// forms are fully reviewable here. Everything else is deny-only, with an Atlas inspection link.
// This is a disclosure policy, NOT a claim that aliases/wrappers make these commands harmless.
function actionDetails(prompt: Record<string, unknown>) {
  const command = prompt.command;
  const reviewable = typeof command === "string" && /^(pwd|git status(?: --short)?|git diff(?: --stat)?|git log -1 --oneline)$/.test(command) && !prompt.edit;
  return { command: reviewable ? command : "[command withheld: inspect in Atlas]", contentWithheld: !reviewable };
}
async function live(agent: AgentPrincipal, runId: string, requestId?: string) {
  const row = visible(agent, runId);
  const conn = connForProfile(row.hermesProfile ?? null);
  const s = await HermesExecutionClient.status(conn, runId);
  const current = visible(agent, runId);
  if (current.sessionId !== row.sessionId || current.hermesProfile !== row.hermesProfile)
    throw new HttpError(409, "approval_changed", "Run routing changed during inspection; no response sent");
  // No legacy fallback. Native authority binds prompt identity and generation atomically.
  const prompts = (s.pending_controls ?? []).filter((p) => p.kind === "approval" && (!requestId || p.prompt_id === requestId));
  const prompt = prompts[0];
  if (
    s.run_id !== runId ||
    s.session_id !== row.sessionId ||
    s.status !== "waiting_for_approval" ||
    !Number.isSafeInteger(s.execution_generation) ||
    (s.execution_generation ?? -1) < 0 ||
    prompts.length !== 1 ||
    !handle.safeParse(prompt.prompt_id).success ||
    prompt.execution_generation !== s.execution_generation ||
    !Array.isArray(prompt.choices) ||
    !prompt.choices.includes("deny")
  )
    throw new HttpError(409, "approval_changed", "Approval no longer matches a supported pending authority request");
  const fingerprintSha = sha256(
    canonical({
      userId: agent.user.id,
      runId,
      sessionId: row.sessionId,
      profile: row.hermesProfile,
      authority: conn.baseUrl,
      generation: s.execution_generation,
      prompt,
    }),
  );
  return {
    conn,
    profile: row.hermesProfile,
    prompt,
    fingerprintSha,
    sessionId: row.sessionId,
    generation: s.execution_generation as number,
    action: actionDetails(prompt),
  };
}
type Review = {
  userId: string;
  tokenId: string;
  runId: string;
  requestId: string;
  sessionId: string;
  generation: number;
  fingerprintSha: string;
  expiresAt: number;
};
export const APPROVAL_RESPONSE_TOOLS: ToolDef[] = [
  tool({
    name: "atlas_inspect_approval",
    description:
      "Inspect one live request by runId and optional requestId (required if multiple pending); issue a five-minute review receipt and stable action fingerprint. Unsupported shell text is withheld and deny-only. " +
      note,
    scope: "approvals.read",
    input: inspectInput,
    run: async (raw, { agent }) => {
      authorize(agent, "approvals.read");
      const { runId, requestId: requestedId } = inspectInput.parse(raw);
      const snapshot = await live(agent, runId, requestedId);
      const requestId = handle.parse(snapshot.prompt.prompt_id);
      authorize(agent, "approvals.read");
      visible(agent, runId);
      const reviewId = newId("apr");
      const expiresAt = Date.now() + 300_000;
      const review: Review = {
        userId: agent.user.id,
        tokenId: agent.tokenId,
        runId,
        requestId,
        sessionId: snapshot.sessionId,
        generation: snapshot.generation,
        fingerprintSha: snapshot.fingerprintSha,
        expiresAt,
      };
      getDb()
        .insert(schema.idempotency)
        .values({ key: reviewId, scope: REVIEW_SCOPE, response: JSON.stringify(review) })
        .run();
      return {
        reviewId,
        runId,
        requestId,
        executionGeneration: snapshot.generation,
        fingerprintSha: snapshot.fingerprintSha,
        expiresAt: new Date(expiresAt).toISOString(),
        action: snapshot.action,
        allowedChoices: snapshot.action.contentWithheld ? ["deny"] : ["once", "deny"],
        href: `/chat/${encodeURIComponent(snapshot.sessionId)}`,
        note,
      };
    },
  }),
  tool({
    name: "atlas_respond_approval",
    description:
      "Submit approve-once or deny against a reviewed fingerprint. High risk: delegates authority, not evidence of a human tap. No session/always, retries, or restart. Uncertain outcomes consume the attempt. " +
      note,
    scope: "approvals.respond",
    input: responseInput,
    run: async (raw, { agent }) => {
      authorize(agent, "approvals.respond");
      const input = responseInput.parse(raw);
      const saved = getDb().select().from(schema.idempotency).where(eq(schema.idempotency.key, input.reviewId)).get();
      const review: Review | null = saved?.scope === REVIEW_SCOPE ? JSON.parse(saved.response) : null;
      if (!review || review.userId !== agent.user.id || review.tokenId !== agent.tokenId || review.fingerprintSha !== input.fingerprintSha)
        throw new HttpError(409, "approval_review_invalid", "Review receipt does not match this token and fingerprint");
      const checkExpiry = () => {
        if (Date.now() >= review.expiresAt) throw new HttpError(409, "approval_review_expired", "Review expired; inspect again before responding");
      };
      checkExpiry();
      const snapshot = await live(agent, review.runId, review.requestId);
      if (snapshot.fingerprintSha !== review.fingerprintSha) throw new HttpError(409, "approval_changed", "The reviewed request changed; no response sent");
      if (input.choice === "once" && snapshot.action.contentWithheld)
        throw new HttpError(409, "approval_details_withheld", "Cannot approve an action whose details were withheld; inspect and approve in Atlas");
      if (!(snapshot.prompt.choices as unknown[]).includes(input.choice)) throw new HttpError(409, "approval_changed", "Choice is no longer offered");
      // Persistent cross-token/process single-use claim by immutable request identity, NOT by
      // review receipt or command fingerprint. Claim BEFORE delivery; never clear on failure.
      const key = `mcp-approval-attempt:${sha256(canonical([review.userId, review.runId, review.sessionId, review.generation, review.requestId]))}`;
      let dispatchStarted = false;
      let result;
      try {
        result = await HermesExecutionClient.approveBound(
          snapshot.conn,
          review.runId,
          {
            choice: input.choice,
            request_id: review.requestId,
            execution_generation: review.generation,
          },
          () => {
            // Runs AFTER transport admission, synchronously through claim and fetch. Upstream
            // still atomically validates immutable request identity/generation at resolution.
            authorize(agent, "approvals.respond");
            const current = visible(agent, review.runId);
            const conn = connForProfile(current.hermesProfile ?? null);
            if (
              current.sessionId !== review.sessionId ||
              current.hermesProfile !== snapshot.profile ||
              conn.baseUrl !== snapshot.conn.baseUrl ||
              conn.apiKey !== snapshot.conn.apiKey
            )
              throw new HttpError(409, "approval_changed", "Run routing changed before dispatch; no response sent");
            checkExpiry();
            const claim = getDb()
              .insert(schema.idempotency)
              .values({ key, scope: ATTEMPT_SCOPE, response: JSON.stringify({ outcome: "unknown", choice: input.choice }) })
              .onConflictDoNothing()
              .run();
            if (!claim.changes)
              throw new HttpError(409, "approval_consumed", "This request already has a delivery attempt; do not retry. Inspect Atlas for the outcome.");
            dispatchStarted = true;
            return undefined;
          },
        );
      } catch (err) {
        if (!dispatchStarted) throw err;
        if (err instanceof UpstreamError && err.kind === "conflict")
          throw new HttpError(409, "approval_not_pending", "The bound request is no longer pending; no retry");
        throw new HttpError(
          502,
          "approval_outcome_unknown",
          "Delivery outcome is uncertain. No automatic retry; inspect Atlas. This attempt remains consumed.",
        );
      }
      if (result.prompt_id !== review.requestId || !["resolved", "already_resolved"].includes(result.status))
        throw new HttpError(502, "approval_outcome_unknown", "Unrecognized acknowledgement; inspect Atlas, do not retry");
      getDb()
        .update(schema.idempotency)
        .set({ response: JSON.stringify({ outcome: result.status, choice: input.choice }) })
        .where(eq(schema.idempotency.key, key))
        .run();
      if (result.status === "already_resolved")
        throw new HttpError(409, "approval_not_pending", "The request was already resolved; this call did not resolve it");
      // Do not overwrite the mutable run cache: another prompt may already be waiting.
      return { outcome: "resolved", choice: input.choice, requestId: review.requestId, fingerprintSha: review.fingerprintSha, note };
    },
  }),
];
