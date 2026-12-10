/** Sessions read model (lib/sessions.ts, server/sessions/read.ts) and the artifact registry (lib/artifacts.ts, server/artifacts/store.ts). */
import { beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { __setTestDatabase, getDb, schema } from "@/server/db";
import { claimInstance, createSession, resolveUser, type CurrentUser } from "@/server/auth";
import { __resetAgentRate, mintAgentToken } from "@/server/agent-access/tokens";
import { createItem, updateItem } from "@/server/work/store";
import { finishRegisteredRun, registerAgentRun } from "@/server/work/registered-runs";
import {
  canFileSession,
  chatRunIdOf,
  groupSessions,
  inArea,
  needsYou,
  runtimeLabel,
  runtimeOf,
  sessionOfChat,
  sessionOfRun,
  sessionStateOfChat,
  sessionStateOfRun,
  type RunInput,
  type Session,
} from "@/lib/sessions";
import { lineageOf, madeBy, prKey, prLabel, reviseText, shelfOf, type Artifact } from "@/lib/artifacts";
import * as sessionsRoute from "@/app/api/sessions/route";
import * as sessionRoute from "@/app/api/sessions/[id]/route";
import * as artifactsRoute from "@/app/api/artifacts/route";
import * as artifactRoute from "@/app/api/artifacts/[id]/route";
import * as versionsRoute from "@/app/api/artifacts/[id]/versions/route";

const cid = "sessions-test";
const NOW = Date.parse("2026-12-04T12:00:00Z");

const runInput = (over: Partial<RunInput> = {}): RunInput => ({
  ref: "R-7",
  title: "Security review",
  state: "running",
  stalled: false,
  summary: null,
  prUrl: null,
  item: { id: "t1", title: "Bets launch review", kind: "thread", parentId: "p1" },
  area: { id: "a1", title: "Momentum" },
  profile: "default",
  tokenId: null,
  tokenName: null,
  hermesSessionId: "hs_1",
  lastEvent: "Checking the login rate limit",
  decision: null,
  approval: false,
  startedAt: "2026-12-04T11:00:00Z",
  updatedAt: "2026-12-04T11:50:00Z",
  finishedAt: null,
  parentRef: null,
  ...over,
});

describe("session states", () => {
  it("maps every run state to the plan's five", () => {
    expect(sessionStateOfRun("running")).toEqual({ state: "running", outcome: null });
    expect(sessionStateOfRun("waiting", { decision: true })).toEqual({ state: "needs_input", outcome: null });
    expect(sessionStateOfRun("waiting")).toEqual({ state: "your_turn", outcome: null });
    expect(sessionStateOfRun("interrupted")).toEqual({ state: "paused", outcome: null });
    expect(sessionStateOfRun("failed")).toEqual({ state: "your_turn", outcome: "failed" });
    expect(sessionStateOfRun("done")).toEqual({ state: "ended", outcome: "done" });
    // A pending approval in the run's chat is input it needs, whatever the run last said.
    expect(sessionStateOfRun("running", { approval: true }).state).toBe("needs_input");
    expect(sessionStateOfRun("done", { approval: true }).state).toBe("ended");
  });
  it("keeps only chat turns in flight", () => {
    expect(sessionStateOfChat("waiting_for_approval")).toBe("needs_input");
    expect(sessionStateOfChat("reconnecting")).toBe("paused");
    expect(sessionStateOfChat("disconnected")).toBe("paused");
    expect(sessionStateOfChat("queued")).toBe("running");
    for (const done of ["completed", "failed", "cancelled", "interrupted"]) expect(sessionStateOfChat(done)).toBeNull();
  });
});

describe("runtime and where", () => {
  it("reads the runtime from the run's chat or its agent connection, never a guess", () => {
    expect(runtimeOf({ sessionId: "hs_1", profile: "default" })).toEqual({ runtime: "Hermes", where: null });
    expect(runtimeOf({ sessionId: "hs_1", profile: "coder" })).toEqual({ runtime: "Hermes", where: "coder" });
    expect(runtimeOf({ sessionId: "loc_abc" })).toEqual({ runtime: "Claude", where: "Atlas" });
    expect(runtimeOf({ tokenId: "agt_1", tokenName: "Claude Code laptop", profile: "dev" })).toEqual({ runtime: "Claude Code laptop", where: "dev" });
    expect(runtimeOf({ tokenId: "agt_1", tokenName: "Codex", profile: "codex" })).toEqual({ runtime: "Codex", where: null });
    expect(runtimeOf({ tokenId: "agt_1", tokenName: null })).toEqual({ runtime: "Agent", where: null });
    // Server-owned runs (scheduled, task runs) run on Hermes.
    expect(runtimeOf({ profile: "default" }).runtime).toBe("Hermes");
    expect(runtimeLabel({ runtime: "Hermes", where: "coder" })).toBe("Hermes · coder");
  });
});

describe("a run as a session", () => {
  it("carries its task, area, step line and links", () => {
    const s = sessionOfRun(runInput({ prUrl: "https://github.com/o/r/pull/9" }));
    expect(s).toMatchObject({
      id: "R-7",
      source: "run",
      task: { id: "t1", title: "Bets launch review" },
      area: { id: "a1" },
      unfiled: false,
      state: "running",
      step: "Checking the login rate limit",
      links: { task: "/areas?item=t1", chat: "/chat/hs_1", pr: "https://github.com/o/r/pull/9" },
    });
  });
  it("names the question it waits on, and how it ended", () => {
    const asks = sessionOfRun(runInput({ state: "waiting", decision: { ref: "D-3", question: "Rack or desk?" } }));
    expect(asks).toMatchObject({ state: "needs_input", decisionRef: "D-3", step: "Rack or desk?" });
    const failed = sessionOfRun(runInput({ state: "failed", summary: "Vendor portal timed out", finishedAt: "2026-12-04T11:55:00Z" }));
    expect(failed).toMatchObject({ state: "your_turn", outcome: "failed", step: "Vendor portal timed out", endedAt: "2026-12-04T11:55:00Z" });
  });
  it("is filed on an area (no task) for a scheduled run, and drops a bad PR link", () => {
    const s = sessionOfRun(runInput({ item: { id: "a1", title: "Momentum", kind: "area", parentId: null }, prUrl: "javascript:alert(1)" }));
    expect(s.task).toBeNull();
    expect(s.unfiled).toBe(false);
    expect(s.links.pr).toBeNull();
  });
  it("counts as the task's once its conversation is filed under that task", () => {
    const onArea = { item: { id: "a1", title: "Momentum", kind: "area", parentId: null } };
    const loose = sessionOfRun(runInput(onArea));
    expect(canFileSession(loose)).toBe(true);
    const filed = sessionOfRun(runInput({ ...onArea, filedUnder: { id: "t9", title: "Pricing page" } }));
    expect(filed).toMatchObject({ task: { id: "t9", title: "Pricing page" }, links: { task: "/areas?item=t9" } });
    expect(canFileSession(filed)).toBe(false);
    // With no conversation there is nothing to file.
    expect(canFileSession(sessionOfRun(runInput({ ...onArea, hermesSessionId: null })))).toBe(false);
  });
});

describe("session actions", () => {
  it("a chat turn's Stop takes its run id; a run has none here", () => {
    expect(chatRunIdOf({ id: "chat-run1", source: "chat" })).toBe("run1");
    expect(chatRunIdOf({ id: "R-7", source: "run" })).toBeNull();
  });
});

describe("a chat turn as a session", () => {
  const chat = {
    runId: "run1",
    sessionId: "hs_9",
    status: "running",
    profile: null,
    title: null,
    inputPreview: "Plan my week",
    task: null,
    area: null,
    startedAt: "2026-12-04T11:58:00Z",
    updatedAt: "2026-12-04T11:59:00Z",
  };
  it("is unfiled when no task or area holds the chat", () => {
    expect(sessionOfChat(chat)).toMatchObject({
      id: "chat-run1",
      source: "chat",
      title: "Plan my week",
      unfiled: true,
      state: "running",
      links: { chat: "/chat/hs_9" },
    });
  });
  it("is gone once the turn has finished", () => {
    expect(sessionOfChat({ ...chat, status: "completed" })).toBeNull();
  });
});

describe("the sheet's groups", () => {
  const s = (id: string, over: Partial<Session>): Session => ({ ...sessionOfRun(runInput({ ref: id })), ...over });
  it("puts what needs you first, then running, paused and recently ended", () => {
    const list = [
      s("R-1", { state: "running" }),
      s("R-2", { state: "your_turn", updatedAt: "2026-12-04T11:59:00Z" }),
      s("R-3", { state: "needs_input", updatedAt: "2026-12-04T10:00:00Z" }),
      s("R-4", { state: "paused" }),
      s("R-5", { state: "ended", endedAt: "2026-12-04T09:00:00Z" }),
      s("R-6", { state: "ended", endedAt: "2026-11-20T09:00:00Z" }),
    ];
    const g = groupSessions(list, NOW);
    expect(g.needs.map((x) => x.id)).toEqual(["R-3", "R-2"]);
    expect(g.running.map((x) => x.id)).toEqual(["R-1"]);
    expect(g.paused.map((x) => x.id)).toEqual(["R-4"]);
    expect(g.ended.map((x) => x.id)).toEqual(["R-5"]);
    expect(list.filter(needsYou)).toHaveLength(2);
    expect(inArea(list, "a1")).toHaveLength(6);
    expect(inArea(list, "other")).toHaveLength(0);
  });
});

describe("artifact helpers", () => {
  const a = (id: string, over: Partial<Artifact> = {}): Artifact => ({
    id,
    title: id,
    kind: "doc",
    state: "live",
    url: null,
    path: null,
    area: null,
    task: null,
    session: null,
    routine: null,
    version: 1,
    supersedesId: null,
    createdVia: "owner",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    ...over,
  });
  it("reads a PR link and keys it once", () => {
    expect(prLabel("https://github.com/NickBolles/repo/pull/142")).toBe("NickBolles/repo#142");
    expect(prLabel("https://example.com/x")).toBeNull();
    expect(prKey("https://github.com/O/R/pull/3/files")).toBe(prKey("https://github.com/o/r/pull/3"));
  });
  it("follows versions both ways and folds superseded ones off the shelf", () => {
    const list = [a("v1", { state: "superseded" }), a("v2", { supersedesId: "v1", version: 2 }), a("p", { kind: "pr" })];
    expect(lineageOf(list, "v1")).toEqual(["v1", "v2"]);
    expect(lineageOf(list, "v2")).toEqual(["v1", "v2"]);
    expect(shelfOf(list).map((g) => [g.kind, g.items.map((x) => x.id)])).toEqual([
      ["doc", ["v2"]],
      ["pr", ["p"]],
    ]);
    expect(reviseText(a("v2", { version: 2, task: { id: "t", title: "Run sheet" } }), "add the cues")).toContain('on the task "Run sheet": add the cues');
  });
  it("says where each thing on the shelf came from, from what was recorded", () => {
    expect(madeBy(a("x", { session: { id: "R-4", ref: "R-4", title: "Fix login" }, task: { id: "t", title: "Login" } }))).toBe("Made by R-4 for Login");
    expect(madeBy(a("x", { routine: "weekly-review", area: { id: "a", title: "Home" } }))).toBe("Made by /weekly-review in Home");
    expect(madeBy(a("x"))).toBe("Added by you");
    expect(madeBy(a("x", { createdVia: "atlas" }))).toBe("Made by Atlas");
  });
});

describe("sessions and artifacts API", () => {
  let owner: CurrentUser;
  let cookie: string;
  let areaId: string;
  let taskId: string;
  const req = (path: string, method = "GET", body?: unknown) =>
    new NextRequest(`http://localhost${path}`, {
      method,
      headers: { "x-jarvis-csrf": "1", cookie, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const ctx = <P extends Record<string, string>>(params: P) => ({ params: Promise.resolve(params) });
  const json = async <T>(res: Response) => {
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    return (await res.json()) as T;
  };

  beforeEach(() => {
    __setTestDatabase();
    __resetAgentRate();
    const id = claimInstance({ setupCode: "TESTCODE", name: "Owner", passcode: "synthetic-pass" });
    cookie = `jarvis_session=${createSession(id).token}`;
    owner = resolveUser(new Headers(), createSession(id).token)!;
    areaId = createItem(owner, { kind: "area", title: "Church sound" }, cid).id;
    taskId = createItem(owner, { kind: "thread", title: "Mixer comparison", parentId: areaId }, cid).id;
  });

  it("lists runs as sessions with their runtime, area and task; filters by area and task", async () => {
    const token = mintAgentToken(owner, { name: "Claude Code laptop", profile: "dev", scopes: ["work.read", "runs.write"] }, cid);
    const run = registerAgentRun(owner, "dev", { itemId: taskId, title: "Compare mixers" }, cid, token.view.id);
    const other = createItem(owner, { kind: "area", title: "Home" }, cid).id;
    const { sessions } = await json<{ sessions: Session[] }>(await sessionsRoute.GET(req("/api/sessions"), ctx({})));
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      id: run.ref,
      runtime: "Claude Code laptop",
      where: "dev",
      state: "running",
      task: { id: taskId },
      area: { id: areaId },
    });
    expect((await json<{ sessions: Session[] }>(await sessionsRoute.GET(req(`/api/sessions?area=${areaId}`), ctx({})))).sessions).toHaveLength(1);
    expect((await json<{ sessions: Session[] }>(await sessionsRoute.GET(req(`/api/sessions?area=${other}`), ctx({})))).sessions).toHaveLength(0);
    // A project shows what runs in the tasks inside it.
    expect((await json<{ sessions: Session[] }>(await sessionsRoute.GET(req(`/api/sessions?task=${areaId}`), ctx({})))).sessions).toHaveLength(1);
    expect((await json<{ sessions: Session[] }>(await sessionsRoute.GET(req(`/api/sessions?task=${taskId}`), ctx({})))).sessions).toHaveLength(1);
    const one = await json<{ session: Session }>(await sessionRoute.GET(req(`/api/sessions/${run.ref}`), ctx({ id: run.ref })));
    expect(one.session.title).toBe("Compare mixers");
    expect((await sessionRoute.GET(req("/api/sessions/R-999"), ctx({ id: "R-999" }))).status).toBe(404);
    expect((await sessionsRoute.GET(req("/api/sessions?task=nope"), ctx({}))).status).toBe(404);
  });

  it("adds chat turns in flight that are not a run's own chat, and lifts an approval onto the run", async () => {
    const run = registerAgentRun(owner, "default", { itemId: taskId, title: "Draft the run sheet", hermesSessionId: "hs_run" }, cid, null);
    const db = getDb();
    db.insert(schema.runs).values({ runId: "c1", sessionId: "hs_run", userId: owner.id, idempotencyKey: "k1", status: "waiting_for_approval" }).run();
    db.insert(schema.runs)
      .values({ runId: "c2", sessionId: "hs_loose", userId: owner.id, idempotencyKey: "k2", status: "running", inputPreview: "Plan my week" })
      .run();
    db.insert(schema.runs).values({ runId: "c3", sessionId: "hs_old", userId: owner.id, idempotencyKey: "k3", status: "completed" }).run();
    const { sessions } = await json<{ sessions: Session[] }>(await sessionsRoute.GET(req("/api/sessions"), ctx({})));
    expect(sessions.map((s) => s.id).sort()).toEqual([run.ref, "chat-c2"].sort());
    expect(sessions.find((s) => s.id === run.ref)).toMatchObject({ state: "needs_input", step: "Waits for your approval", runtime: "Hermes" });
    expect(sessions.find((s) => s.id === "chat-c2")).toMatchObject({ unfiled: true, title: "Plan my week" });
  });

  it("a run on the area counts as a task's once its conversation is filed under that task", async () => {
    const run = registerAgentRun(owner, "default", { itemId: areaId, title: "Look around", hermesSessionId: "hs_area" }, cid, null);
    const list = async () => (await json<{ sessions: Session[] }>(await sessionsRoute.GET(req("/api/sessions"), ctx({})))).sessions;
    expect((await list()).find((s) => s.id === run.ref)).toMatchObject({ task: null, chatSessionId: "hs_area" });
    const at = new Date().toISOString();
    getDb()
      .insert(schema.workItems)
      .values({
        id: "wk_hs_area",
        userId: owner.id,
        parentId: taskId,
        kind: "conversation",
        title: "Look around",
        sessionId: "hs_area",
        status: "in_progress",
        createdAt: at,
        updatedAt: at,
      })
      .run();
    expect((await list()).find((s) => s.id === run.ref)).toMatchObject({ task: { id: taskId, title: "Mixer comparison" } });
  });

  it("hides sessions of archived tasks", async () => {
    registerAgentRun(owner, "default", { itemId: taskId, title: "Gone soon" }, cid, null);
    updateItem(owner, taskId, { archived: true }, cid);
    expect((await json<{ sessions: Session[] }>(await sessionsRoute.GET(req("/api/sessions"), ctx({})))).sessions).toHaveLength(0);
  });

  it("registers a run's PR once, and creates, updates and revises artifacts", async () => {
    const run = registerAgentRun(owner, "default", { itemId: taskId, title: "Rate limit on login" }, cid, null);
    getDb().update(schema.agentRuns).set({ prUrl: "https://github.com/o/r/pull/142" }).where(eq(schema.agentRuns.id, run.runId)).run();
    finishRegisteredRun(owner, run.runId, "done", "Opened the PR", new Date());
    const first = await json<{ artifacts: Artifact[] }>(await artifactsRoute.GET(req("/api/artifacts"), ctx({})));
    const again = await json<{ artifacts: Artifact[] }>(await artifactsRoute.GET(req("/api/artifacts?kind=pr"), ctx({})));
    expect(first.artifacts).toHaveLength(1);
    expect(again.artifacts.map((a) => a.id)).toEqual(first.artifacts.map((a) => a.id));
    expect(first.artifacts[0]).toMatchObject({
      kind: "pr",
      state: "live",
      url: "https://github.com/o/r/pull/142",
      task: { id: taskId },
      area: { id: areaId },
      session: { ref: run.ref },
      createdVia: "atlas",
    });

    // A run without a PR registers nothing; a bad link is refused.
    expect((await artifactsRoute.POST(req("/api/artifacts", "POST", { title: "x", kind: "doc", url: "http://insecure" }), ctx({}))).status).toBe(400);
    expect((await artifactsRoute.POST(req("/api/artifacts", "POST", { title: "x", kind: "doc" }), ctx({}))).status).toBe(400);

    const made = await json<{ artifact: Artifact }>(
      await artifactsRoute.POST(
        req("/api/artifacts", "POST", { title: "Christmas Eve run sheet", kind: "doc", url: "https://docs.example.com/run", run: run.ref }),
        ctx({}),
      ),
    );
    expect(made.artifact).toMatchObject({ state: "draft", version: 1, task: { id: taskId }, session: { ref: run.ref } });
    const live = await json<{ artifact: Artifact; undo: { state: string } }>(
      await artifactRoute.PATCH(req(`/api/artifacts/${made.artifact.id}`, "PATCH", { state: "live" }), ctx({ id: made.artifact.id })),
    );
    expect(live.artifact.state).toBe("live");
    expect(live.undo.state).toBe("draft");
    const v2 = await json<{ artifact: Artifact }>(
      await versionsRoute.POST(
        req(`/api/artifacts/${made.artifact.id}/versions`, "POST", { url: "https://docs.example.com/run-2" }),
        ctx({ id: made.artifact.id }),
      ),
    );
    expect(v2.artifact).toMatchObject({ version: 2, supersedesId: made.artifact.id, kind: "doc", task: { id: taskId } });
    const view = await json<{ artifact: Artifact; versions: Artifact[] }>(
      await artifactRoute.GET(req(`/api/artifacts/${made.artifact.id}`), ctx({ id: made.artifact.id })),
    );
    expect(view.artifact.state).toBe("superseded");
    expect(view.versions.map((v) => v.version)).toEqual([1, 2]);
    // The old version cannot be revised again.
    expect(
      (await versionsRoute.POST(req(`/api/artifacts/${made.artifact.id}/versions`, "POST", { url: "https://x.example.com" }), ctx({ id: made.artifact.id })))
        .status,
    ).toBe(409);
    expect((await json<{ artifacts: Artifact[] }>(await artifactsRoute.GET(req(`/api/artifacts?area=${areaId}&kind=doc`), ctx({})))).artifacts).toHaveLength(2);
    expect((await artifactRoute.GET(req("/api/artifacts/art_nope"), ctx({ id: "art_nope" }))).status).toBe(404);
  });
});
