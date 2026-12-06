import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { __setTestDatabase, getDb, schema } from "@/server/db";
import { claimInstance, createSession, resolveUser, type CurrentUser } from "@/server/auth";
import { agentFromToken, mintAgentToken, __resetAgentRate } from "@/server/agent-access/tokens";
import { handleMcp } from "@/server/agent-access/mcp";
import { DEFAULT_AGENT_SCOPES, RISKY_AGENT_SCOPES, type AgentScope } from "@/lib/agent-access";
import { HermesExecutionClient } from "@/integrations/hermes/client";
import { createItem, updateItem } from "@/server/work/store";
import { APPROVAL_RESPONSE_TOOLS } from "@/server/agent-access/approval-response";
import { __resetHermesBudget, acquireHermesSlot, hermesBudgetStats } from "@/server/http/hermes-budget";
import { connForProfile } from "@/server/agents/routing";
vi.mock("@/server/agents/routing", async (original) => ({ ...(await original<object>()), connForProfile: vi.fn(() => ({ baseUrl: "https://hermes.test" })) }));
let owner: CurrentUser;
let agent: NonNullable<ReturnType<typeof agentFromToken>>;
const prompt = () => ({
  kind: "approval",
  prompt_id: "prompt-1",
  execution_generation: 7,
  command: "git status --short",
  description: "Review status",
  choices: ["once", "deny", "session", "always"],
});
const status = () => ({ run_id: "r1", session_id: "s1", status: "waiting_for_approval", execution_generation: 7, pending_controls: [prompt()] });
async function call(name: string, args = {}, scopes: AgentScope[] = agent.scopes) {
  const reply = await handleMcp({ ...agent, scopes }, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, "test");
  const result = reply!.result as { isError?: boolean; content: { text: string }[] };
  return { error: !!result.isError, value: JSON.parse(result.content[0].text) };
}
const inspect = () => call("atlas_inspect_approval", { runId: "r1", requestId: "prompt-1" });
const respond = (review: { reviewId: string; fingerprintSha: string }, choice = "once") => call("atlas_respond_approval", { ...review, choice });
beforeEach(() => {
  __setTestDatabase();
  __resetHermesBudget({ max: 1, reserve: 0, burst: 1000 });
  vi.mocked(connForProfile).mockReturnValue({ baseUrl: "https://hermes.test" });
  __resetAgentRate();
  const id = claimInstance({ setupCode: "TESTCODE", name: "Owner", passcode: "synthetic-pass" });
  owner = resolveUser(new Headers(), createSession(id).token)!;
  agent = agentFromToken(
    mintAgentToken(owner, { name: "Claude", profile: "claude", scopes: ["approvals.read", "approvals.respond"] as AgentScope[] }, "test").token,
  )!;
  getDb()
    .insert(schema.runs)
    .values({
      runId: "r1",
      sessionId: "s1",
      userId: owner.id,
      idempotencyKey: "r1",
      status: "waiting_for_approval",
      pendingApproval: JSON.stringify({ requestId: "prompt-1" }),
    })
    .run();
  vi.spyOn(HermesExecutionClient, "status").mockResolvedValue(status());
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify({ status: "resolved", prompt_id: "prompt-1" }), { headers: { "content-type": "application/json" } }),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
function binding(value: { reviewId: string; fingerprintSha: string }) {
  return { reviewId: value.reviewId, fingerprintSha: value.fingerprintSha };
}
describe("delegated approval responses", () => {
  it.each(["revoked", "scope", "expiry", "profile", "session", "connection", "owner", "archived", "excluded"])(
    "rejects %s after real transport queue admission",
    async (change) => {
      const r = binding((await inspect()).value);
      const blocker = await acquireHermesSlot("interactive");
      const response = respond(r);
      await vi.waitFor(() => expect(hermesBudgetStats().queued).toBe(1));
      expect(fetch).not.toHaveBeenCalled();
      if (change === "revoked")
        getDb().update(schema.agentTokens).set({ revokedAt: new Date().toISOString() }).where(eq(schema.agentTokens.id, agent.tokenId)).run();
      if (change === "scope")
        getDb()
          .update(schema.agentTokens)
          .set({ scopes: JSON.stringify(["approvals.read"]) })
          .where(eq(schema.agentTokens.id, agent.tokenId))
          .run();
      if (change === "expiry") vi.spyOn(Date, "now").mockReturnValue(Date.now() + 301_000);
      if (change === "profile") getDb().update(schema.runs).set({ hermesProfile: "replacement" }).where(eq(schema.runs.runId, "r1")).run();
      if (change === "session") getDb().update(schema.runs).set({ sessionId: "replacement" }).where(eq(schema.runs.runId, "r1")).run();
      if (change === "connection") vi.mocked(connForProfile).mockReturnValue({ baseUrl: "https://replacement.test" });
      if (change === "owner") getDb().update(schema.runs).set({ userId: "other" }).where(eq(schema.runs.runId, "r1")).run();
      if (change === "archived") getDb().insert(schema.sessionMeta).values({ sessionId: "s1", userId: owner.id, archived: true }).run();
      if (change === "excluded") {
        const item = createItem(owner, { kind: "area", title: "Hidden" }, "test");
        getDb().update(schema.workItems).set({ primarySessionId: "s1" }).where(eq(schema.workItems.id, item.id)).run();
        updateItem(owner, item.id, { settings: { aiPolicy: "excluded" } }, "test");
      }
      blocker.release();
      const code = ["revoked", "scope"].includes(change)
        ? "forbidden"
        : change === "expiry"
          ? "approval_review_expired"
          : ["owner", "archived", "excluded"].includes(change)
            ? "not_found"
            : "approval_changed";
      expect(await response).toMatchObject({ error: true, value: { error: code } });
      expect(fetch).not.toHaveBeenCalled();
      expect(hermesBudgetStats()).toMatchObject({ active: 0, queued: 0 });
      expect(
        getDb()
          .select()
          .from(schema.idempotency)
          .all()
          .filter((r) => r.scope === "mcp-approval-attempt-v1"),
      ).toHaveLength(0);
    },
  );
  it.each([null, "{broken", "{}"])("inspects authoritative approval with stale cache %s", async (pendingApproval) => {
    getDb().update(schema.runs).set({ status: "running", pendingApproval }).where(eq(schema.runs.runId, "r1")).run();
    expect(await inspect()).toMatchObject({ error: false, value: { requestId: "prompt-1" } });
    expect(HermesExecutionClient.status).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each(["missing", "foreign", "private", "archived", "excluded"])("does not query authority for %s runs even with stale cache", async (hidden) => {
    getDb().update(schema.runs).set({ status: "running", pendingApproval: null }).where(eq(schema.runs.runId, "r1")).run();
    if (hidden === "missing") getDb().delete(schema.runs).where(eq(schema.runs.runId, "r1")).run();
    if (hidden === "foreign") getDb().update(schema.runs).set({ userId: "other" }).where(eq(schema.runs.runId, "r1")).run();
    if (hidden === "private" || hidden === "archived")
      getDb()
        .insert(schema.sessionMeta)
        .values({ sessionId: "s1", userId: hidden === "private" ? "other" : owner.id, archived: hidden === "archived" })
        .run();
    if (hidden === "excluded") {
      const item = createItem(owner, { kind: "area", title: "Hidden" }, "test");
      getDb().update(schema.workItems).set({ primarySessionId: "s1" }).where(eq(schema.workItems.id, item.id)).run();
      updateItem(owner, item.id, { settings: { aiPolicy: "excluded" } }, "test");
    }
    expect(await inspect()).toMatchObject({ error: true, value: { error: "not_found" } });
    expect(HermesExecutionClient.status).not.toHaveBeenCalled();
  });
  it("requires explicit risky scope at direct invocation; never grants session/always or general Hermes capability", async () => {
    expect(DEFAULT_AGENT_SCOPES).not.toContain("approvals.respond");
    expect(RISKY_AGENT_SCOPES["approvals.respond" as AgentScope]).toMatch(/authority/i);
    expect(await call("atlas_respond_approval", {}, ["approvals.read"])).toMatchObject({ error: true, value: { error: "forbidden" } });
    expect(agent.user.capabilities.has("hermes.approve")).toBe(false);
    const r = binding((await inspect()).value);
    for (const choice of ["session", "always"]) expect(await respond(r, choice)).toMatchObject({ error: true, value: { error: "validation" } });
    expect(await call("atlas_respond_approval", { runId: "r1", choice: "once" })).toMatchObject({ error: true, value: { error: "validation" } });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("enforces authorization even when the tool runner is invoked directly", async () => {
    const t = APPROVAL_RESPONSE_TOOLS.find((t) => t.name === "atlas_respond_approval")!;
    await expect(t.run({}, { agent: { ...agent, scopes: ["approvals.read"] }, correlationId: "test" })).rejects.toMatchObject({ code: "forbidden" });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("binds receipts to one token and rejects revoked or scope-reduced grants", async () => {
    const r = binding((await inspect()).value);
    const original = agent;
    agent = agentFromToken(mintAgentToken(owner, { name: "Other", profile: "claude", scopes: ["approvals.read", "approvals.respond"] }, "test").token)!;
    expect(await respond(r)).toMatchObject({ error: true, value: { error: "approval_review_invalid" } });
    agent = original;
    getDb()
      .update(schema.agentTokens)
      .set({ scopes: JSON.stringify(["approvals.read"]) })
      .where(eq(schema.agentTokens.id, agent.tokenId))
      .run();
    expect(await respond(r)).toMatchObject({ error: true, value: { error: "forbidden" } });
    getDb()
      .update(schema.agentTokens)
      .set({ scopes: JSON.stringify(agent.scopes), revokedAt: new Date().toISOString() })
      .where(eq(schema.agentTokens.id, agent.tokenId))
      .run();
    expect(await respond(r)).toMatchObject({ error: true, value: { error: "forbidden" } });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("invalidates a receipt when its authority connection changes before response", async () => {
    const r = binding((await inspect()).value);
    vi.mocked(connForProfile).mockReturnValue({ baseUrl: "https://replacement.test" });
    expect(await respond(r)).toMatchObject({ error: true, value: { error: "approval_changed" } });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("rejects run routing changes while checking the live request", async () => {
    const r = binding((await inspect()).value);
    vi.mocked(HermesExecutionClient.status).mockImplementation(async () => {
      getDb().update(schema.runs).set({ hermesProfile: "replacement" }).where(eq(schema.runs.runId, "r1")).run();
      return status();
    });
    expect(await respond(r)).toMatchObject({ error: true, value: { error: "approval_changed" } });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("rejects token revocation during the live status read", async () => {
    const r = binding((await inspect()).value);
    vi.mocked(HermesExecutionClient.status).mockImplementation(async () => {
      getDb().update(schema.agentTokens).set({ revokedAt: new Date().toISOString() }).where(eq(schema.agentTokens.id, agent.tokenId)).run();
      return status();
    });
    expect(await respond(r)).toMatchObject({ error: true, value: { error: "forbidden" } });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("rejects ambiguous requests, wrong prompt kind and mismatched prompt generation", async () => {
    const s = status();
    s.pending_controls.push({ ...prompt(), prompt_id: "second" });
    vi.mocked(HermesExecutionClient.status).mockResolvedValue(s);
    expect(await call("atlas_inspect_approval", { runId: "r1" })).toMatchObject({ error: true, value: { error: "approval_changed" } });
    s.pending_controls = [{ ...prompt(), kind: "clarify" }];
    expect(await inspect()).toMatchObject({ error: true, value: { error: "approval_changed" } });
    s.pending_controls = [{ ...prompt(), execution_generation: 6 }];
    expect(await inspect()).toMatchObject({ error: true, value: { error: "approval_changed" } });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("preserves an upstream rejection if the request expires after the live read", async () => {
    const r = binding((await inspect()).value);
    vi.mocked(fetch).mockResolvedValue(new Response("{}", { status: 409 }));
    expect(await respond(r)).toMatchObject({ error: true, value: { error: "approval_not_pending" } });
    expect(await respond(r)).toMatchObject({ error: true, value: { error: "approval_consumed" } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("can discover the single live request without trusting cached identity", async () => {
    const a = await call("atlas_inspect_approval", { runId: "r1" });
    expect(a).toMatchObject({ error: false, value: { requestId: "prompt-1" } });
  });
  it("returns stable fingerprint and useful reviewed action, then sends exact binding once", async () => {
    const a = (await inspect()).value,
      b = (await inspect()).value;
    expect(a.fingerprintSha).toMatch(/^[a-f0-9]{64}$/);
    expect(a.fingerprintSha).toBe(b.fingerprintSha);
    expect(a.action).toEqual({ command: "git status --short", contentWithheld: false });
    expect(a.note).toMatch(/not.*proof.*human/i);
    expect(await respond(binding(a))).toMatchObject({ error: false, value: { outcome: "resolved", choice: "once" } });
    expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)).toEqual({ choice: "once", request_id: "prompt-1", execution_generation: 7 });
    expect(await respond(binding(b))).toMatchObject({ error: true, value: { error: "approval_consumed" } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it.each(["replacement", "generation", "command", "resolved", "session", "legacy"])("rejects %s without delivery", async (change) => {
    const r = binding((await inspect()).value);
    const next = status();
    if (change === "replacement") next.pending_controls[0].prompt_id = "prompt-2";
    if (change === "generation") next.execution_generation = 8;
    if (change === "command") next.pending_controls[0].command = "git diff";
    if (change === "resolved") next.pending_controls = [];
    if (change === "session") next.session_id = "other";
    if (change === "legacy") delete (next as Partial<typeof next>).execution_generation;
    vi.mocked(HermesExecutionClient.status).mockResolvedValue(next);
    expect(await respond(r)).toMatchObject({ error: true, value: { error: "approval_changed" } });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("rejects expired review and altered fingerprint", async () => {
    vi.useFakeTimers();
    const a = (await inspect()).value;
    const r = binding(a);
    expect(await respond({ ...r, fingerprintSha: "a".repeat(64) })).toMatchObject({ error: true, value: { error: "approval_review_invalid" } });
    vi.setSystemTime(Date.now() + 301_000);
    expect(await respond(r)).toMatchObject({ error: true, value: { error: "approval_review_expired" } });
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each(["owner", "private", "archived", "excluded"])("rechecks %s visibility after review", async (hidden) => {
    const r = binding((await inspect()).value);
    if (hidden === "owner") getDb().update(schema.runs).set({ userId: "other" }).where(eq(schema.runs.runId, "r1")).run();
    if (hidden === "private" || hidden === "archived")
      getDb()
        .insert(schema.sessionMeta)
        .values({ sessionId: "s1", userId: hidden === "private" ? "other" : owner.id, archived: hidden === "archived" })
        .run();
    if (hidden === "excluded") {
      const area = createItem(owner, { kind: "area", title: "Hidden" }, "test");
      getDb().update(schema.workItems).set({ primarySessionId: "s1" }).where(eq(schema.workItems.id, area.id)).run();
      updateItem(owner, area.id, { settings: { aiPolicy: "excluded" } }, "test");
    }
    expect(await respond(r)).toMatchObject({ error: true, value: { error: "not_found" } });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("withholds unreviewable shell payload; allows bound deny but not approve", async () => {
    const s = status();
    s.pending_controls[0].command = "curl -u user:private-secret https://example.test";
    vi.mocked(HermesExecutionClient.status).mockResolvedValue(s);
    const a = (await inspect()).value;
    expect(JSON.stringify(a)).not.toContain("private-secret");
    expect(a.action.contentWithheld).toBe(true);
    expect(await respond(binding(a))).toMatchObject({ error: true, value: { error: "approval_details_withheld" } });
    expect(await respond(binding(a), "deny")).toMatchObject({ error: false, value: { outcome: "resolved", choice: "deny" } });
  });
  it("arbitrates concurrent submissions across independently issued review receipts", async () => {
    const a = binding((await inspect()).value),
      b = binding((await inspect()).value);
    const results = await Promise.all([respond(a), respond(b, "deny")]);
    expect(results.filter((r) => !r.error)).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it.each(["timeout", "busy", "malformed", "already_resolved"])("does not retry or report success on %s", async (failure) => {
    const r = binding((await inspect()).value);
    if (failure === "timeout") vi.mocked(fetch).mockRejectedValue(new Error("socket lost"));
    else
      vi.mocked(fetch).mockResolvedValue(
        new Response(JSON.stringify(failure === "already_resolved" ? { status: failure, prompt_id: "prompt-1" } : {}), {
          status: failure === "busy" ? 429 : 200,
          headers: { "content-type": "application/json" },
        }),
      );
    const result = await respond(r);
    expect(result).toMatchObject({ error: true, value: { error: failure === "already_resolved" ? "approval_not_pending" : "approval_outcome_unknown" } });
    expect(await respond(r)).toMatchObject({ error: true, value: { error: "approval_consumed" } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
