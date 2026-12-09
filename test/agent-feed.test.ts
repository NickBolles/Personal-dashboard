/**
 * Claude Duet ↔ Atlas (docs/duet.md): the requester feed, the digest on every tool result, the long-poll, the task
 * status tool and requester questions. Runs through /api/mcp against the in-process mock Hermes, with the requester
 * (profile "claude") starting a task that another agent (momentumchief) works on and reports from.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { startMockServer } from "../mock-upstreams/server.mjs";
import { MOCK_PROFILE_KEYS } from "../mock-upstreams/hermes.mjs";
import { __setTestDatabase, getDb, schema } from "@/server/db";
import { claimInstance, createSession, resolveUser, type CurrentUser } from "@/server/auth";
import { saveIntegration } from "@/integrations/store";
import { demoPresets } from "@/integrations/demo";
import { getSessionDetail, reconcileRun } from "@/server/assistant";
import { saveAgentSettings } from "@/server/agents/routing";
import { suggestedKeyEnv } from "@/lib/agents";
import * as store from "@/server/work/store";
import { __resetAgentRate, mintAgentToken } from "@/server/agent-access/tokens";
import { WAIT } from "@/server/agent-access/feed-tools";
import { recordRunEvent } from "@/server/work/run-events";
import { answerDecisionRef } from "@/server/work/decision-store";
import { taskInstructions, briefFooter } from "@/server/work/task-runs";
import { policyInstructions } from "@/lib/away";
import { decodeCursor, deriveTaskState, digestLine, encodeCursor, NEXT_STEP, TASK_STATES } from "@/lib/agent-feed";
import { SYSTEM_RUN_EVENTS } from "@/lib/cw-runs";
import * as mcpRoute from "@/app/api/mcp/route";
import type { AgentScope } from "@/lib/agent-access";

const cid = "duet";
const KEY_ENV = suggestedKeyEnv("momentumchief");
const DUET: AgentScope[] = ["work.read", "work.write", "decisions.write", "runs.write", "tasks.run"];
const WORKER: AgentScope[] = ["work.read", "decisions.write", "runs.write"];

let server: Server;
let owner: CurrentUser;
let duet: string;
let worker: string;
let n = 0;

type Res = { isError: boolean; value: Record<string, any>; extra: string[]; structured: Record<string, any> | undefined }; // eslint-disable-line @typescript-eslint/no-explicit-any
async function call(token: string, name: string, args: Record<string, unknown> = {}): Promise<Res> {
  const res = await mcpRoute.POST(
    new NextRequest("http://localhost/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method: "tools/call", params: { name, arguments: args } }),
    }),
  );
  const j = (await res.json()) as { result: { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> } };
  return {
    isError: !!j.result.isError,
    value: JSON.parse(j.result.content[0]!.text),
    extra: j.result.content.slice(1).map((c) => c.text),
    structured: j.result.structuredContent as Res["structured"],
  };
}
async function ok(token: string, name: string, args: Record<string, unknown> = {}) {
  const r = await call(token, name, args);
  expect(r.isError, JSON.stringify(r.value)).toBe(false);
  return r;
}

function tree() {
  const area = store.createItem(owner, { kind: "area", title: "Portfolio" }, cid);
  store.updateItem(owner, area.id, { settings: { agentMode: "momentumchief" } } as never, cid);
  const task = store.createItem(owner, { kind: "thread", title: "Find what makes the odds page slow", parentId: area.id }, cid);
  return { area, task };
}
async function startTask() {
  const { task } = tree();
  const started = await ok(duet, "jarvis_start_task", { itemId: task.id, brief: "Profile the odds page and report the slowest query." });
  return { task, ...(started.value as { ref: string; runId: string; sessionId: string }) };
}
const progress = (ref: string, summary: string, moment = "found") => ok(worker, "jarvis_run_event", { runId: ref, type: "progress", moment, summary });
/** Let the mock assistant finish every turn in this chat (Atlas reconciles its own run rows). */
async function settle(sessionId: string) {
  for (let i = 0; i < 100; i++) {
    const open = getDb()
      .select()
      .from(schema.runs)
      .where(eq(schema.runs.sessionId, sessionId))
      .all()
      .filter((r) => !["completed", "failed", "cancelled", "interrupted"].includes(r.status));
    if (!open.length) return;
    for (const r of open) await reconcileRun(r.runId).catch(() => null);
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error("mock run did not finish");
}

beforeAll(async () => {
  server = startMockServer({ port: 0 });
  await new Promise((r) => server.once("listening", r));
  process.env.JARVIS_MOCK_UPSTREAM_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  delete process.env[KEY_ENV];
  server?.close();
});
beforeEach(() => {
  __setTestDatabase();
  __resetAgentRate();
  WAIT.pollMs = 25;
  const id = claimInstance({ setupCode: "TESTCODE", name: "Owner", passcode: "synthetic-pass" });
  owner = resolveUser(new Headers(), createSession(id).token)!;
  const h = demoPresets()!.hermes!;
  saveIntegration("hermes", { enabled: true, config: h.config, secrets: h.secrets });
  process.env[KEY_ENV] = MOCK_PROFILE_KEYS.momentumchief;
  saveAgentSettings({ routing: true, aguiStream: false, routes: [{ profile: "momentumchief", keyEnv: KEY_ENV, baseUrl: null }] });
  duet = mintAgentToken(owner, { name: "Claude Duet", profile: "claude", scopes: DUET }, cid).token;
  worker = mintAgentToken(owner, { name: "Momentum", profile: "momentumchief", scopes: WORKER }, cid).token;
});

describe("pure rules", () => {
  it("cursor round-trips and rejects junk", () => {
    const c = encodeCursor("2026-12-08T10:00:00.000Z", "revt_1");
    expect(decodeCursor(c)).toEqual({ at: "2026-12-08T10:00:00.000Z", id: "revt_1" });
    expect(decodeCursor("not-a-cursor")).toBeNull();
    expect(decodeCursor(encodeCursor("yesterday", "x"))).toBeNull();
  });
  it("the digest names the urgent kinds first and says what to call", () => {
    expect(digestLine([])).toBeNull();
    const line = digestLine([{ kind: "progress" }, { kind: "question_for_you" }, { kind: "progress" }])!;
    expect(line).toBe(
      "[Atlas] 3 unread updates on tasks you started: 1 question for you, 2 progress reports. Call jarvis_updates to read them and answer with jarvis_answer_question.",
    );
    expect(digestLine([{ kind: "done" }])).toBe("[Atlas] 1 unread update on tasks you started: 1 finished. Call jarvis_updates to read them.");
  });
  it("task state: questions for you first, then owner approvals, the end, owner decisions, a silent chat", () => {
    const base = { runState: "running", turn: "running" as const, turnEndedAfterReport: false, openQuestionsForYou: 0, openOwnerDecisions: 0 };
    expect(deriveTaskState({ ...base, runState: null, turn: null })).toBe("not_started");
    expect(deriveTaskState(base)).toBe("working");
    expect(deriveTaskState({ ...base, openQuestionsForYou: 1, turn: "approval" })).toBe("needs_your_answer");
    expect(deriveTaskState({ ...base, turn: "approval" })).toBe("waiting_for_owner_approval");
    expect(deriveTaskState({ ...base, runState: "done", openOwnerDecisions: 1 })).toBe("done");
    expect(deriveTaskState({ ...base, openOwnerDecisions: 1 })).toBe("waiting_for_owner_decision");
    expect(deriveTaskState({ ...base, turn: "ended", turnEndedAfterReport: true })).toBe("stopped_without_report");
    expect(deriveTaskState({ ...base, turn: "ended", turnEndedAfterReport: false })).toBe("working");
    for (const s of TASK_STATES) expect(NEXT_STEP[s]).toBeTruthy();
  });
  it("questions and answers are Atlas-written run events, never sendable through jarvis_run_event", () => {
    expect(SYSTEM_RUN_EVENTS).toEqual(expect.arrayContaining(["question", "answer"]));
  });
  it("a bot-started task chat is told to report, not that it is an unattended scheduled run", () => {
    const text = taskInstructions("propose", "claude");
    expect(text).toContain("jarvis_run_event");
    expect(text).toContain("jarvis_ask_requester for @claude");
    expect(text).not.toContain("unattended");
    expect(text).not.toMatch(/Do not make changes yourself with tools/);
    expect(policyInstructions("propose")).toContain("unattended"); // the scheduled-run text is unchanged
    expect(briefFooter({ id: "wk_1", title: "T" }, "R-9", "claude")).toContain("jarvis_ask_requester (runId R-9)");
    expect(briefFooter({ id: "wk_1", title: "T" }, "R-9")).not.toContain("jarvis_ask_requester");
  });
});

describe("the requester feed (through MCP)", () => {
  it("progress reaches the requester: a digest on its next call, then once through jarvis_updates", async () => {
    const { ref, task } = await startTask();
    // The start is the requester's own act: no digest for it.
    const quiet = await ok(duet, "jarvis_search", { q: "odds" });
    expect(quiet.extra).toEqual([]);
    await progress(ref, "Slowest query is the basketball markets join (2.4 s)");
    // Any next call carries the digest, in content and structuredContent; it does not consume the update.
    const noisy = await ok(duet, "jarvis_get_item", { id: task.id });
    expect(noisy.extra).toEqual(["[Atlas] 1 unread update on tasks you started: 1 progress report. Call jarvis_updates to read them."]);
    expect(noisy.structured?.atlasUpdates).toMatchObject({ unread: 1 });
    expect(noisy.value.item.id).toBe(task.id); // the original result is untouched
    // The worker's own calls never get the requester's digest.
    expect((await ok(worker, "jarvis_search", { q: "odds" })).extra).toEqual([]);
    const peek = await ok(duet, "jarvis_updates", { peek: true });
    expect(peek.value.updates).toHaveLength(1);
    const read = await ok(duet, "jarvis_updates");
    expect(read.value.updates).toEqual([
      expect.objectContaining({
        kind: "progress",
        itemId: task.id,
        run: ref,
        task: "Find what makes the odds page slow",
        text: "found: Slowest query is the basketball markets join (2.4 s)",
      }),
    ]);
    expect(read.value.following).toEqual([expect.objectContaining({ run: ref, worker: "momentumchief", state: "running" })]);
    expect(read.extra).toEqual([]); // feed tools never carry the digest
    expect((await ok(duet, "jarvis_updates")).value.updates).toEqual([]);
    expect((await ok(duet, "jarvis_search", { q: "odds" })).extra).toEqual([]);
    // Re-reading from an older cursor works; a made-up cursor is refused.
    expect((await ok(duet, "jarvis_updates", { cursor: peek.value.cursor.replace(/./, (c: string) => c) })).value.updates).toEqual([]);
    expect((await call(duet, "jarvis_updates", { cursor: "nope" })).value).toMatchObject({ error: "cursor" });
    // The end of the run comes through too.
    await ok(worker, "jarvis_run_update", { runId: ref, state: "done", summary: "Added an index; p95 1.1 s → 180 ms" });
    const end = await ok(duet, "jarvis_updates");
    expect(end.value.updates).toEqual([expect.objectContaining({ kind: "done", text: "Added an index; p95 1.1 s → 180 ms" })]);
  });

  it("another agent's runs never show up in this feed", async () => {
    await startTask();
    const other = mintAgentToken(owner, { name: "Other", profile: "chiefofstaff", scopes: ["work.read"] }, cid).token;
    const { value } = await ok(other, "jarvis_updates");
    expect(value.updates).toEqual([]);
    expect(value.following).toEqual([]);
  });

  it("a question for the requester: asked by the task's agent, seen in the feed, answered into the task chat once", async () => {
    const { ref, sessionId } = await startTask();
    const asked = await ok(worker, "jarvis_ask_requester", {
      runId: ref,
      question: "Basketball only, or every league?",
      choices: ["Basketball", "Every league"],
    });
    expect(asked.value).toMatchObject({ run: ref, to: "agent:claude" });
    const { value } = await ok(duet, "jarvis_updates");
    const q = value.updates.find((u: { kind: string }) => u.kind === "question_for_you");
    expect(q).toMatchObject({ questionId: asked.value.questionId, text: "Basketball only, or every league?", choices: ["Basketball", "Every league"] });
    expect(value.openQuestions).toEqual([asked.value.questionId]);
    // The digest leads with it.
    await ok(worker, "jarvis_ask_requester", { runId: ref, question: "Is staging data OK?" });
    expect((await ok(duet, "jarvis_search", { q: "odds" })).extra[0]).toMatch(/^\[Atlas\] 1 unread update on tasks you started: 1 question for you\./);
    // Only the requester can answer, and only once (also when two answers race). The task chat is between turns, so the answer is its next message.
    await settle(sessionId);
    expect((await call(worker, "jarvis_answer_question", { questionId: q.questionId, answer: "x" })).value).toMatchObject({ error: "forbidden" });
    const [answered, raced] = await Promise.all([
      call(duet, "jarvis_answer_question", { questionId: q.questionId, answer: "Basketball only for now." }),
      call(duet, "jarvis_answer_question", { questionId: q.questionId, answer: "Every league." }),
    ]);
    expect(answered.value).toMatchObject({ questionId: q.questionId, run: ref, delivered: "message" });
    expect(raced.value).toMatchObject({ error: "answered" });
    expect((await call(duet, "jarvis_answer_question", { questionId: q.questionId, answer: "again" })).value).toMatchObject({ error: "answered" });
    // The answer is in the task chat, for its agent.
    await settle(sessionId);
    const detail = await getSessionDetail(owner, sessionId);
    const texts = detail.timeline.flatMap((t) => (t.kind === "user" && "text" in t ? [t.text] : []));
    expect(texts.some((t) => t.includes("Answer from @claude") && t.includes("Basketball only for now."))).toBe(true);
    // The question is no longer open; the other one still is.
    expect((await ok(duet, "jarvis_updates")).value.openQuestions).toHaveLength(1);
  });

  it("answering never restarts work the owner closed", async () => {
    const { ref, task, sessionId } = await startTask();
    const asked = await ok(worker, "jarvis_ask_requester", { runId: ref, question: "Prod or staging?" });
    await settle(sessionId);
    store.updateItem(owner, task.id, { status: "abandoned", reason: "Not needed" }, cid);
    expect((await call(duet, "jarvis_answer_question", { questionId: asked.value.questionId, answer: "Prod" })).value).toMatchObject({ error: "closed" });
  });

  it("a task's agent can't ask a requester that does not exist", async () => {
    const { task } = tree();
    const own = await ok(worker, "jarvis_run_start", { itemId: task.id, title: "My own run" });
    expect((await call(worker, "jarvis_ask_requester", { runId: own.value.ref, question: "Anyone?" })).value).toMatchObject({ error: "no_requester" });
    const { ref } = await startTask();
    // Someone else's run: not found.
    const stranger = mintAgentToken(owner, { name: "Stranger", profile: "devchief", scopes: WORKER }, cid).token;
    expect((await call(stranger, "jarvis_ask_requester", { runId: ref, question: "Hi?" })).value).toMatchObject({ error: "not_found" });
    // Lifecycle event types stay Atlas-only.
    expect((await call(worker, "jarvis_run_event", { runId: ref, type: "question", summary: "fake" })).isError).toBe(true);
  });

  it("owner decisions on the task and owner answers reach the requester, which still can't answer them", async () => {
    const { ref, task } = await startTask();
    const raised = await ok(worker, "jarvis_raise_decision", { itemId: task.id, runId: ref, question: "Add the index on prod now?", choices: ["Yes", "Wait"] });
    const first = await ok(duet, "jarvis_updates");
    expect(first.value.updates).toEqual([expect.objectContaining({ kind: "owner_decision", decision: raised.value.ref, run: ref, choices: ["Yes", "Wait"] })]);
    const status = await ok(duet, "jarvis_task_status", { itemId: task.id });
    expect(status.value.ownerDecisions).toEqual([expect.objectContaining({ ref: raised.value.ref })]);
    answerDecisionRef(owner.id, raised.value.ref, "Yes", "queue", cid);
    const second = await ok(duet, "jarvis_updates");
    expect(second.value.updates).toEqual([expect.objectContaining({ kind: "owner_answered", decision: raised.value.ref, answer: "Yes" })]);
  });

  it("a chat that stops without a report is news, and the status tool shows its last reply", async () => {
    const { ref, task, sessionId } = await startTask();
    // The worker's turn ends without any run_event / run_update (the bug this fixes, seen on R-213/R-214/R-222).
    await settle(sessionId);
    const { value } = await ok(duet, "jarvis_updates");
    expect(value.updates).toEqual([expect.objectContaining({ kind: "chat_idle", run: ref })]);
    const status = await ok(duet, "jarvis_task_status", { itemId: task.id });
    expect(status.value).toMatchObject({ state: "stopped_without_report", task: { id: task.id }, chat: { turn: "ended" } });
    expect(status.value.next).toBe(NEXT_STEP.stopped_without_report);
    expect(status.value.runs[0]).toMatchObject({ run: ref, worker: "momentumchief", startedByYou: true });
    // The owner asks for a summary through the requester; the chat's reply is what the status tool shows.
    await ok(duet, "jarvis_steer_task", { itemId: task.id, message: "Summarize where things stand", ownerAsked: true });
    await settle(sessionId);
    const after = await ok(duet, "jarvis_task_status", { itemId: task.id });
    expect(after.value.chat.lastReply?.text, JSON.stringify(after.value.chat)).toContain("Summarize where things stand");
    // Without tasks.run, the chat text stays private.
    const reader = mintAgentToken(owner, { name: "Reader", profile: "brain", scopes: ["work.read"] }, cid).token;
    const limited = await ok(reader, "jarvis_task_status", { itemId: task.id });
    expect(limited.value.chat.lastReply).toBeNull();
    expect(limited.value.chat.note).toMatch(/tasks\.run/);
  });

  it("a chat whose agent reported during its turn is not flagged as silent", async () => {
    const { ref, task, sessionId } = await startTask();
    await progress(ref, "Profiled the page; the markets join dominates");
    await settle(sessionId);
    const { value } = await ok(duet, "jarvis_updates");
    expect(value.updates.map((u: { kind: string }) => u.kind)).toEqual(["progress"]);
    expect((await ok(duet, "jarvis_task_status", { itemId: task.id })).value.state).toBe("working");
  });

  it("an approval wait is one update however often it is polled, and a long gap is paged from the oldest", async () => {
    const { ref, runId, sessionId } = await startTask();
    await settle(sessionId);
    await ok(duet, "jarvis_updates"); // drain (chat_idle from the mock's failed first turn)
    const turn = getDb().select().from(schema.runs).where(eq(schema.runs.sessionId, sessionId)).all()[0]!;
    getDb()
      .update(schema.runs)
      .set({ status: "waiting_for_approval", completedAt: null, pendingApproval: JSON.stringify({ requestId: "p1", description: "Run the migration" }) })
      .where(eq(schema.runs.runId, turn.runId))
      .run();
    const first = await ok(duet, "jarvis_updates");
    expect(first.value.updates).toEqual([expect.objectContaining({ kind: "approval_needed", run: ref, text: "Run the migration" })]);
    getDb()
      .update(schema.runs)
      .set({ lastCheckedAt: new Date(Date.now() + 5_000).toISOString() })
      .where(eq(schema.runs.runId, turn.runId))
      .run();
    expect((await ok(duet, "jarvis_updates")).value.updates).toEqual([]);
    getDb()
      .update(schema.runs)
      .set({ status: "completed", pendingApproval: null, completedAt: turn.completedAt })
      .where(eq(schema.runs.runId, turn.runId))
      .run();
    // 60 reports between two reads: the first read returns the oldest 50 and says there is more.
    for (let i = 0; i < 60; i++)
      getDb().transaction((tx) => recordRunEvent(tx, { userId: owner.id, runId, type: "progress", summary: `step ${i}`, via: "agent:momentumchief" }));
    // All in the same millisecond: order (and the cursor) must follow insertion, not the random ids.
    getDb()
      .update(schema.runEvents)
      .set({ createdAt: new Date().toISOString() })
      .where(and(eq(schema.runEvents.runId, runId), eq(schema.runEvents.type, "progress")))
      .run();
    const page1 = await ok(duet, "jarvis_updates");
    expect(page1.value.more).toBe(true);
    expect(page1.value.updates).toHaveLength(50);
    expect(page1.value.updates[0].text).toBe("step 0");
    const page2 = await ok(duet, "jarvis_updates");
    expect(page2.value.updates.map((u: { text: string }) => u.text)).toEqual(Array.from({ length: 10 }, (_, i) => `step ${50 + i}`));
  });

  it("waits for the next update, or times out with nothing", async () => {
    const { ref, task } = await startTask();
    const empty = await ok(duet, "jarvis_wait_for_update", { timeoutSec: 1 });
    expect(empty.value).toMatchObject({ timedOut: true, updates: [] });
    const waiting = ok(duet, "jarvis_wait_for_update", { timeoutSec: 10, itemId: task.id });
    setTimeout(() => void progress(ref, "Reproduced the slow page locally", "made"), 120);
    const woke = await waiting;
    expect(woke.value.timedOut).toBe(false);
    expect(woke.value.updates).toEqual([expect.objectContaining({ kind: "progress", text: "made: Reproduced the slow page locally" })]);
  });
});
