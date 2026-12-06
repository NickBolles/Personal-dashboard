import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { __setTestDatabase, getDb, schema } from "@/server/db";
import { claimInstance, createSession, resolveUser, type CurrentUser } from "@/server/auth";
import { agentFromToken, mintAgentToken, __resetAgentRate } from "@/server/agent-access/tokens";
import { handleMcp } from "@/server/agent-access/mcp";
import { DEFAULT_AGENT_SCOPES, normaliseScopes, type AgentScope } from "@/lib/agent-access";
import { createItem, updateItem } from "@/server/work/store";

let owner: CurrentUser;
const scope = "approvals.read" as AgentScope;
function principal(scopes: AgentScope[] = [scope]) {
  return agentFromToken(mintAgentToken(owner, { name: "Claude", profile: "claude", scopes }, "test").token)!;
}
async function call(name: string, args = {}, scopes?: AgentScope[]) {
  const reply = await handleMcp(principal(scopes), { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, "test");
  const result = reply!.result as { isError?: boolean; content: { text: string }[] };
  return { error: !!result.isError, value: JSON.parse(result.content[0].text) };
}
function run(runId: string, patch: Partial<typeof schema.runs.$inferInsert> = {}) {
  getDb()
    .insert(schema.runs)
    .values({
      runId,
      sessionId: `session-${runId}`,
      userId: owner.id,
      idempotencyKey: runId,
      status: "waiting_for_approval",
      pendingApproval: JSON.stringify({
        requestId: "prompt-1",
        command: "curl -u alice:private-secret https://example.test",
        description: "private-secret",
        token: "private-secret",
        choices: ["once", "deny"],
      }),
      ...patch,
    })
    .run();
}
beforeEach(() => {
  __setTestDatabase();
  __resetAgentRate();
  const id = claimInstance({ setupCode: "TESTCODE", name: "Owner", passcode: "synthetic-pass" });
  owner = resolveUser(new Headers(), createSession(id).token)!;
});

describe("read-only MCP approvals", () => {
  it("requires explicit scope for discovery and calls, with unchanged defaults and no execution capability", async () => {
    expect(normaliseScopes(["approvals.read"])).toEqual(["approvals.read"]);
    expect(DEFAULT_AGENT_SCOPES).toEqual(["work.read", "work.write", "decisions.write", "runs.write"]);
    const names = async (scopes: AgentScope[]) => {
      const r = await handleMcp(principal(scopes), { jsonrpc: "2.0", id: 1, method: "tools/list" }, "test");
      return (r!.result as { tools: { name: string }[] }).tools.map((t) => t.name);
    };
    expect(await names([scope])).toEqual(["atlas_inspect_approval", "atlas_list_approvals", "atlas_get_approval"]);
    expect(await names(["work.read"])).not.toContain("atlas_list_approvals");
    for (const name of ["atlas_list_approvals", "atlas_get_approval"]) {
      expect(await call(name, { runId: "r1" }, ["work.read"])).toMatchObject({ error: true, value: { error: "forbidden" } });
    }
    expect(principal().user.capabilities.has("hermes.approve")).toBe(false);
    expect(principal().user.capabilities.has("hermes.chat")).toBe(false);
  });

  it("reads only pending owner runs; withholds all free-text payload and never calls upstream or changes runs", async () => {
    run("r1");
    run("other", { userId: "someone-else" });
    run("done", { status: "completed" });
    run("empty", { pendingApproval: null });
    run("bad", { pendingApproval: "not json private-secret" });
    const before = getDb().select().from(schema.runs).all();
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("No upstream calls allowed"));
    try {
      const list = await call("atlas_list_approvals");
      expect(list.error).toBe(false);
      expect(list.value.approvals.map((a: { runId: string }) => a.runId)).toEqual(["r1"]);
      const detail = await call("atlas_get_approval", { runId: "r1" });
      expect(detail.value.approval).toEqual(list.value.approvals[0]);
      expect(detail.value.approval).toMatchObject({
        runId: "r1",
        sessionId: "session-r1",
        status: "waiting_for_approval",
        source: "atlas_cache",
        liveVerified: false,
        contentWithheld: true,
      });
      expect(JSON.stringify(list)).not.toContain("private-secret");
      expect(JSON.stringify(detail)).not.toContain("prompt-1");
      expect(fetch).not.toHaveBeenCalled();
      expect(getDb().select().from(schema.runs).all()).toEqual(before);
      for (const runId of ["other", "done", "empty", "bad", "missing"]) {
        expect(await call("atlas_get_approval", { runId })).toMatchObject({ error: true, value: { error: "not_found" } });
      }
    } finally {
      fetch.mockRestore();
    }
  });

  it("hides excluded/archived linked tasks, archived sessions, private sessions and descendants", async () => {
    const area = createItem(owner, { kind: "area", title: "Private" }, "test");
    const task = createItem(owner, { kind: "thread", title: "Task", parentId: area.id }, "test");
    getDb().update(schema.workItems).set({ primarySessionId: "session-hidden" }).where(eq(schema.workItems.id, task.id)).run();
    updateItem(owner, area.id, { settings: { aiPolicy: "excluded" } }, "test");
    run("hidden");
    run("child", { sessionId: "child-session" });
    run("archived");
    run("private");
    getDb()
      .insert(schema.sessionMeta)
      .values([
        { sessionId: "child-session", userId: owner.id, parentSessionId: "session-hidden" },
        { sessionId: "session-archived", userId: owner.id, archived: true },
        { sessionId: "session-private", userId: "another-owner" },
      ])
      .run();
    expect((await call("atlas_list_approvals")).value.approvals).toEqual([]);
    for (const runId of ["hidden", "child", "archived", "private"]) {
      expect(await call("atlas_get_approval", { runId })).toMatchObject({ error: true, value: { error: "not_found" } });
    }
    updateItem(owner, area.id, { settings: { aiPolicy: "allowed" } }, "test");
    getDb().update(schema.workItems).set({ archived: true }).where(eq(schema.workItems.id, task.id)).run();
    expect((await call("atlas_list_approvals")).value.approvals).toEqual([]);
  });

  it("hides chat links and registered runs on excluded items before limiting", async () => {
    const area = createItem(owner, { kind: "area", title: "Excluded" }, "test");
    updateItem(owner, area.id, { settings: { aiPolicy: "excluded" } }, "test");
    getDb().insert(schema.workLinks).values({ id: "link", itemId: area.id, kind: "chat_session", targetId: "session-link" }).run();
    getDb()
      .insert(schema.agentRuns)
      .values({ id: "agent-run", userId: owner.id, itemId: area.id, profile: "ha", title: "hidden", hermesSessionId: "session-agent" })
      .run();
    run("link", { startedAt: "2000-01-01T00:00:00Z" });
    run("agent", { startedAt: "2000-01-01T00:00:00Z" });
    run("visible");
    expect((await call("atlas_list_approvals", { limit: 1 })).value).toMatchObject({ approvals: [{ runId: "visible" }], hasMore: false });
    expect(await call("atlas_get_approval", { runId: "agent" })).toMatchObject({ error: true, value: { error: "not_found" } });
  });

  it("validates bounded strict inputs and applies limit after visibility", async () => {
    run("a");
    run("b");
    expect((await call("atlas_list_approvals", { limit: 1 })).value).toMatchObject({ approvals: [{ runId: "a" }], hasMore: true });
    for (const args of [{ limit: 0 }, { limit: 51 }, { userId: owner.id }]) {
      expect(await call("atlas_list_approvals", args)).toMatchObject({ error: true, value: { error: "validation" } });
    }
    for (const args of [{}, { runId: "../bad" }, { runId: "a", choice: "once" }]) {
      expect(await call("atlas_get_approval", args)).toMatchObject({ error: true, value: { error: "validation" } });
    }
  });
});
