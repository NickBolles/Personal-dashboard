/** D-66: agents settle their own finished work (docs/agent-tools.md "Settling your own work"). Policy, scope, decision block, undo, activity. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { __setTestDatabase, getDb, schema } from "@/server/db";
import { claimInstance, createSession, resolveUser, type CurrentUser } from "@/server/auth";
import * as store from "@/server/work/store";
import { listActivity } from "@/server/work/activity";
import { __resetAgentRate, mintAgentToken } from "@/server/agent-access/tokens";
import { saveAgentSettings, getAgentSettings } from "@/server/agents/routing";
import { agentSettleCheck, effectiveAgentSettle, type AgentSettleFacts } from "@/lib/agent-settle";
import * as mcpRoute from "@/app/api/mcp/route";
import type { AgentScope } from "@/lib/agent-access";

const sched = vi.hoisted(() => ({ active: false }));
vi.mock("@/server/agents/schedules", async (orig) => ({
  ...(await orig<typeof import("@/server/agents/schedules")>()),
  activeScheduledRunFor: () => (sched.active ? { id: "sjr_test", jobId: "sj_test", startedAt: new Date().toISOString() } : null),
}));

const cid = "test";
const ALL: AgentScope[] = ["work.read", "work.write", "decisions.write", "runs.write"];
const EVIDENCE = { prUrl: "https://github.com/acme/shop/pull/42", verification: "CI green; verify.py 16/16" };
let owner: CurrentUser;
let n = 0;

async function call(token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await mcpRoute.POST(
    new NextRequest("http://localhost/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: ["Bearer", token].join(" ") },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method: "tools/call", params: { name, arguments: args } }),
    }),
  );
  expect(res.status).toBe(200);
  const j = (await res.json()) as { result: { isError?: boolean; content: { text: string }[] } };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read arbitrary tool JSON
  const value = JSON.parse(j.result.content[0]!.text) as Record<string, any>;
  return { isError: !!j.result.isError, value };
}

const item = (id: string) => store.listItems(owner.id, { includeArchived: true }).find((i) => i.id === id)!;

describe("agent settle rules (pure)", () => {
  const ok: AgentSettleFacts = {
    policyOn: true,
    areaMode: "allowed",
    kind: "thread",
    isTopLevel: false,
    status: "in_progress",
    openDecisions: 0,
    ownRun: true,
    assignedToOtherAgent: false,
    otherActiveRun: false,
    gateAllowed: true,
    openChildren: 0,
    summary: "Shipped the fix and checked it live",
    hasEvidence: true,
  };
  it("passes only when every hard limit holds", () => {
    expect(agentSettleCheck(ok)).toEqual({ ok: true });
    const code = (f: Partial<AgentSettleFacts>) => {
      const r = agentSettleCheck({ ...ok, ...f });
      return r.ok ? "ok" : r.code;
    };
    expect(code({ policyOn: false })).toBe("self_settle_off");
    expect(code({ kind: "area", isTopLevel: true })).toBe("bad_item");
    expect(code({ kind: "conversation" })).toBe("bad_item");
    expect(code({ areaMode: "owner_only" })).toBe("area_owner_only");
    expect(code({ assignedToOtherAgent: true })).toBe("other_profile");
    expect(code({ ownRun: false })).toBe("not_your_run");
    expect(code({ otherActiveRun: true })).toBe("other_run_active");
    expect(code({ status: "settled" })).toBe("already_settled");
    expect(code({ status: "abandoned" })).toBe("closed");
    expect(code({ openDecisions: 1 })).toBe("decision_open");
    expect(code({ openChildren: 2 })).toBe("open_children");
    expect(code({ gateAllowed: false })).toBe("settle_blocked");
    expect(code({ summary: "done" })).toBe("summary");
    expect(code({ hasEvidence: false })).toBe("evidence");
    // The policy switch wins over everything else.
    expect(code({ policyOn: false, ownRun: false, openDecisions: 3 })).toBe("self_settle_off");
  });
  it("areas: allowed by default; Finance-like and triage-only stay with the owner; an explicit setting wins", () => {
    expect(effectiveAgentSettle({ title: "Workshop" })).toBe("allowed");
    expect(effectiveAgentSettle({ title: "Finances" })).toBe("owner_only");
    expect(effectiveAgentSettle({ title: "Finance", settings: { agentSettle: "allowed" } })).toBe("allowed");
    expect(effectiveAgentSettle({ title: "Workshop", settings: { agentSettle: "owner_only" } })).toBe("owner_only");
    expect(effectiveAgentSettle({ title: "Workshop", settings: { aiPolicy: "triage_only", agentSettle: "allowed" } })).toBe("owner_only");
    expect(effectiveAgentSettle({ title: "Workshop", settings: { aiPolicy: "excluded" } })).toBe("owner_only");
  });
});

describe("jarvis_settle (MCP)", () => {
  let token: string;
  let other: string;
  let area: { id: string };
  beforeEach(() => {
    __setTestDatabase();
    __resetAgentRate();
    const id = claimInstance({ setupCode: "TESTCODE", name: "Owner", passcode: "synthetic-pass" });
    owner = resolveUser(new Headers(), createSession(id).token)!;
    token = mintAgentToken(owner, { name: "Chief", profile: "chiefofstaff", scopes: ALL }, cid).token;
    other = mintAgentToken(owner, { name: "Dev", profile: "devchief", scopes: ALL }, cid).token;
    area = store.createItem(owner, { kind: "area", title: "Workshop" }, cid);
  });

  async function started(title: string, parentId = area.id) {
    const it = store.createItem(owner, { kind: "thread", title, parentId }, cid);
    store.updateItem(owner, it.id, { status: "in_progress", nextAction: "Do it" }, cid);
    const run = await call(token, "jarvis_run_start", { itemId: it.id, title: `Work on ${title}` });
    expect(run.isError).toBe(false);
    return { id: it.id, runId: run.value.runId as string, ref: run.value.ref as string };
  }

  it("policy on (default): settles with summary + evidence, logs 'Settled by @profile', notifies, and the owner undoes it in one tap", async () => {
    expect(getAgentSettings().agentSelfSettle).toBe(true);
    const t = await started("Fix the bandsaw guard");
    const r = await call(token, "jarvis_settle", { itemId: t.id, runId: t.ref, summary: "Guard refitted and tested", evidence: EVIDENCE });
    expect(r.isError).toBe(false);
    expect(r.value).toMatchObject({ itemId: t.id, status: "settled", from: "in_progress", runRef: t.ref });
    const cur = item(t.id);
    expect(cur).toMatchObject({ status: "settled", settledKind: "agent", settledReason: "Settled by @chiefofstaff: Guard refitted and tested" });
    expect(cur.updatedVia).toBe("agent:chiefofstaff");

    // Activity: one status row by @chiefofstaff with the evidence and an Undo.
    const row = listActivity(owner, { item: t.id }).items.find((a) => a.detail?.includes("Settled by @chiefofstaff: Guard refitted"));
    expect(row).toBeTruthy();
    expect(row!.via).toBe("chiefofstaff");
    expect(row!.detail).toContain("PR https://github.com/acme/shop/pull/42");
    expect(row!.undoOpId).toBe(r.value.undoOpId);
    // Today's "Settled automatically" card lists it with the same undo op.
    const recent = store.recentAutoSettled(owner.id);
    expect(recent.find((x) => x.row.id === t.id)?.opId).toBe(r.value.undoOpId);
    // Owner inbox (updates feed) and the run's own progress event.
    const notes = getDb().select().from(schema.notifications).where(eq(schema.notifications.type, "work.agent_settled")).all();
    expect(notes).toHaveLength(1);
    expect(notes[0]!.title).toBe("@chiefofstaff settled “Fix the bandsaw guard”");
    expect(notes[0]!.deepLink).toBe(`/areas?item=${t.id}`);
    const evs = getDb().select().from(schema.runEvents).where(eq(schema.runEvents.runId, t.runId)).all();
    expect(evs.some((e) => e.type === "progress" && e.summary.startsWith("Settled"))).toBe(true);
    expect(
      getDb()
        .select()
        .from(schema.auditLog)
        .all()
        .some((a) => a.action === "work.status" && a.actor === "agent:chiefofstaff"),
    ).toBe(true);

    // One-click undo: reopens to the previous status and says whose settle it undid.
    store.undoOp(owner, r.value.undoOpId, cid);
    expect(item(t.id)).toMatchObject({ status: "in_progress", settledKind: null, settledReason: null, completedAt: null });
    expect(store.getDetail(owner.id, t.id).events.some((e) => e.reason === "Undid settle by @chiefofstaff")).toBe(true);
    expect(() => store.undoOp(owner, r.value.undoOpId, cid)).toThrow(/Already undone/);
  });

  it("policy off: refused with self_settle_off and nothing changes; turning it back on works again", async () => {
    const t = await started("Sharpen chisels");
    saveAgentSettings({ agentSelfSettle: false });
    const r = await call(token, "jarvis_settle", { itemId: t.id, summary: "All chisels sharpened", evidence: { note: "Checked edges" } });
    expect(r).toMatchObject({ isError: true, value: { error: "self_settle_off" } });
    expect(item(t.id).status).toBe("in_progress");
    const viaRun = await call(token, "jarvis_run_update", {
      runId: t.ref,
      state: "done",
      settle: { summary: "All chisels sharpened", evidence: { note: "ok" } },
    });
    expect(viaRun.isError).toBe(false);
    expect(viaRun.value).toMatchObject({ state: "done", settle: { ok: false, code: "self_settle_off" } });
    expect(item(t.id).status).toBe("in_progress");
    saveAgentSettings({ agentSelfSettle: true });
    expect((await call(token, "jarvis_settle", { itemId: t.id, summary: "All chisels sharpened", evidence: { note: "Checked edges" } })).isError).toBe(false);
  });

  it("scope: only the agent's own run's item; never another profile's item or run; areas can keep it manual", async () => {
    const t = await started("Wax the table");
    const args = { itemId: t.id, summary: "Table waxed twice", evidence: { verification: "Buffed and dry" } };
    // Another profile with no run on it.
    expect((await call(other, "jarvis_settle", args)).value.error).toBe("not_your_run");
    // Another profile naming this agent's run.
    expect((await call(other, "jarvis_settle", { ...args, runId: t.ref })).value.error).toBe("not_found");
    // Assigned to another agent: refused even for the agent whose run is on it.
    getDb().update(schema.workItems).set({ assignee: "agent:devchief" }).where(eq(schema.workItems.id, t.id)).run();
    expect((await call(token, "jarvis_settle", args)).value.error).toBe("other_profile");
    getDb().update(schema.workItems).set({ assignee: null }).where(eq(schema.workItems.id, t.id)).run();
    // Another profile still running on it.
    const theirs = await call(other, "jarvis_run_start", { itemId: t.id, title: "Second coat" });
    expect((await call(token, "jarvis_settle", args)).value.error).toBe("other_run_active");
    await call(other, "jarvis_run_update", { runId: theirs.value.runId, state: "done" });
    // Area set to owner-only.
    store.updateItem(owner, area.id, { settings: { agentSettle: "owner_only" } }, cid);
    expect((await call(token, "jarvis_settle", args)).value.error).toBe("area_owner_only");
    store.updateItem(owner, area.id, { settings: { agentSettle: null } }, cid);
    // Areas and conversations are never settled by agents.
    expect((await call(token, "jarvis_settle", { ...args, itemId: area.id })).value.error).toBe("bad_item");
    expect((await call(token, "jarvis_settle", args)).isError).toBe(false);
    expect(item(t.id).status).toBe("settled");
  });

  it("Finance-like areas stay manual by rule unless the owner allows it there", async () => {
    const fin = store.createItem(owner, { kind: "area", title: "Finance" }, cid);
    const t = await started("Reconcile November", fin.id);
    const args = { itemId: t.id, summary: "November reconciled", evidence: { note: "Balances match" } };
    expect((await call(token, "jarvis_settle", args)).value.error).toBe("area_owner_only");
    store.updateItem(owner, fin.id, { settings: { agentSettle: "allowed" } }, cid);
    expect((await call(token, "jarvis_settle", args)).isError).toBe(false);
  });

  it("an open decision blocks the settle until the owner answers; agents still can't answer it", async () => {
    const t = await started("Pick the new blade");
    const d = await call(token, "jarvis_raise_decision", { itemId: t.id, question: "Which blade?", choices: ["A", "B"] });
    expect(d.isError).toBe(false);
    const args = { itemId: t.id, summary: "Blade fitted and cut-tested", evidence: { note: "Test cut clean" } };
    expect((await call(token, "jarvis_settle", args)).value.error).toBe("decision_open");
    expect(
      (await call(token, "jarvis_run_update", { runId: t.ref, state: "done", settle: { summary: args.summary, evidence: args.evidence } })).value.settle,
    ).toMatchObject({ ok: false, code: "decision_open" });
    expect(item(t.id).status).toBe("in_progress");
    store.answerDecision(owner, t.id, "A", cid);
    expect((await call(token, "jarvis_settle", args)).isError).toBe(false);
  });

  it("needs a real summary, evidence, closed children and passing validations", async () => {
    const t = await started("Build the jig");
    expect((await call(token, "jarvis_settle", { itemId: t.id, summary: "done", evidence: { note: "ok" } })).value.error).toBe("summary");
    expect((await call(token, "jarvis_settle", { itemId: t.id, summary: "Jig built and used", evidence: {} })).value.error).toBe("evidence");
    expect(
      (await call(token, "jarvis_settle", { itemId: t.id, summary: "Jig built and used", evidence: { prUrl: "https://evil.example/pull/1" } })).value.error,
    ).toBe("pr_url");
    const child = store.createItem(owner, { kind: "thread", title: "Cut the base", parentId: t.id }, cid);
    expect((await call(token, "jarvis_settle", { itemId: t.id, summary: "Jig built and used", evidence: { note: "ok" } })).value.error).toBe("open_children");
    store.updateItem(owner, child.id, { status: "abandoned" }, cid);
    expect((await call(token, "jarvis_settle", { itemId: t.id, summary: "Jig built and used", evidence: { note: "ok" } })).isError).toBe(false);
    // Already settled.
    expect((await call(token, "jarvis_settle", { itemId: t.id, summary: "Jig built and used", evidence: { note: "ok" } })).value.error).toBe("already_settled");
  });

  it("both entry points need work.write and are off while the profile's scheduled run is active", async () => {
    const t = await started("Glue the drawer");
    const settle = { summary: "Drawer glued and clamped", evidence: { note: "Square" } };
    // A runs.write-only token of the same profile can finish the run, but not settle through it.
    const runsOnly = mintAgentToken(owner, { name: "Runs", profile: "chiefofstaff", scopes: ["runs.write"] }, cid).token;
    const r = await call(runsOnly, "jarvis_run_update", { runId: t.ref, state: "done", settle });
    expect(r.value).toMatchObject({ state: "done", settle: { ok: false, code: "forbidden" } });
    expect((await call(runsOnly, "jarvis_settle", { itemId: t.id, ...settle })).value.error).toBe("forbidden");
    expect(item(t.id).status).toBe("in_progress");
    sched.active = true;
    try {
      expect((await call(token, "jarvis_settle", { itemId: t.id, ...settle })).value.error).toBe("scheduled_run");
      expect((await call(token, "jarvis_run_update", { runId: t.ref, state: "done", settle })).value.settle).toMatchObject({
        ok: false,
        code: "scheduled_run",
      });
      expect(item(t.id).status).toBe("in_progress");
    } finally {
      sched.active = false;
    }
    expect((await call(token, "jarvis_settle", { itemId: t.id, ...settle })).isError).toBe(false);
  });

  it("jarvis_run_update state done + settle finishes the run and settles its item (the run's PR counts as evidence)", async () => {
    const t = await started("Tune the planer");
    const r = await call(token, "jarvis_run_update", {
      runId: t.ref,
      state: "done",
      prUrl: "https://github.com/acme/shop/pull/7",
      summary: "Planer tuned",
      settle: { summary: "Planer tuned and test board is flat", evidence: {} },
    });
    expect(r.isError).toBe(false);
    expect(r.value).toMatchObject({ state: "done", settle: { ok: true, status: "settled", runRef: t.ref } });
    expect(item(t.id)).toMatchObject({ status: "settled", settledKind: "agent" });
    expect(
      (await call(token, "jarvis_run_update", { runId: t.ref, state: "running", settle: { summary: "x".repeat(20), evidence: { note: "n" } } })).value.error,
    ).toBe("settle_state");
  });
});
