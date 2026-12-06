/**
 * Unified household tasks layer (docs/tasks.md): provider adapters against the mock upstreams (no real Skylight /
 * Home Assistant), the owner API and the jarvis_tasks_* MCP tools (scopes, attribution, undo, partial failure).
 */
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { startMockServer, MOCK_CREDENTIALS } from "../mock-upstreams/server.mjs";
import { __setTestDatabase, getDb, schema } from "@/server/db";
import { claimInstance, createSession, resolveUser, type CurrentUser } from "@/server/auth";
import { saveIntegration } from "@/integrations/store";
import { updatePreferences } from "@/server/settings";
import { refreshSource } from "@/server/sources";
import { __resetAgentRate, capabilitiesForScopes, mintAgentToken } from "@/server/agent-access/tokens";
import { __resetTaskWriteLimits } from "@/server/tasks/writes";
import { __resetHaTaskCache } from "@/server/tasks/home-assistant";
import { createTask, listTaskLists, searchTasks, setTaskDone, taskCtx, undoTask, updateTask } from "@/server/tasks";
import { matchesDue, parseTaskId, parseTaskListId, queryWords, taskMatchScore } from "@/lib/tasks";
import * as mcpRoute from "@/app/api/mcp/route";
import * as tasksRoute from "@/app/api/tasks/route";
import * as completeRoute from "@/app/api/tasks/complete/route";
import * as undoRoute from "@/app/api/tasks/undo/route";

let server: Server;
let base: string;
let owner: CurrentUser;
let session: string;
let n = 0;
const cid = "tasks-test";

async function skylightWrites() {
  return (await (await fetch(`${base}/__mock/skylight/writes`)).json()).writes as { method: string; path: string; body: unknown }[];
}

function mcp(token: string, body: unknown) {
  return mcpRoute.POST(
    new NextRequest("http://localhost/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    }),
  );
}

async function call(token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await mcp(token, { jsonrpc: "2.0", id: ++n, method: "tools/call", params: { name, arguments: args } });
  const j = (await res.json()) as { result: { isError?: boolean; content: { text: string }[] } };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read arbitrary tool JSON
  return { isError: !!j.result.isError, value: JSON.parse(j.result.content[0]!.text) as Record<string, any> };
}

async function toolNames(token: string) {
  const res = await mcp(token, { jsonrpc: "2.0", id: ++n, method: "tools/list" });
  return ((await res.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
}

function ownerReq(url: string, init: { method?: string; body?: unknown } = {}) {
  return new NextRequest(`http://localhost${url}`, {
    method: init.method ?? "GET",
    headers: {
      cookie: `jarvis_session=${session}`,
      "content-type": "application/json",
      ...(init.method && init.method !== "GET" ? { "x-jarvis-csrf": "1" } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}

const ctxArg = { params: Promise.resolve({}) };

beforeAll(async () => {
  server = startMockServer({ port: 0 });
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // One database for the file: the mock Skylight refresh token rotates (like the real one), so the rotated token the
  // adapter stored must survive between tests.
  __setTestDatabase();
  const id = claimInstance({ setupCode: "TESTCODE", name: "Nick", passcode: "synthetic-pass" });
  const s = createSession(id);
  session = s.token;
  owner = resolveUser(new Headers(), s.token)!;
  updatePreferences({ timezone: "America/Chicago" });
  saveIntegration("skylight", {
    enabled: true,
    config: { mode: "direct", baseUrl: `${base}/skylight`, frameId: "4418006", members: "13600771", writes: "true" },
    secrets: { refreshToken: MOCK_CREDENTIALS.skylightRefresh },
  });
  saveIntegration("home_assistant", { enabled: true, config: { baseUrl: `${base}/ha` }, secrets: { token: MOCK_CREDENTIALS.haToken } });
}, 30_000);
afterAll(() => server?.close());

beforeEach(async () => {
  await fetch(`${base}/__mock/reset`, { method: "POST" });
  __resetAgentRate();
  __resetTaskWriteLimits();
  __resetHaTaskCache();
  saveIntegration("skylight", { config: { writes: "true" } });
  saveIntegration("home_assistant", { config: { baseUrl: `${base}/ha` } });
  saveIntegration("todos", { enabled: true, config: { provider: "home_assistant", haEntityId: "todo.shopping_list" } });
  getDb().delete(schema.taskWrites).run();
  getDb().delete(schema.skylightWrites).run();
  getDb().delete(schema.auditLog).run();
  const r = await refreshSource("skylight");
  expect(r.status.state).toBe("ok");
}, 30_000);

describe("task ids and matching", () => {
  it("keeps colons inside item ids and refuses malformed ids", () => {
    expect(parseTaskId("home_assistant:todo.shopping_list:uid:with:colons")).toEqual({
      provider: "home_assistant",
      listId: "todo.shopping_list",
      itemId: "uid:with:colons",
    });
    expect(parseTaskId("skylight:chores:55900629-2026-11-09-0600")).toMatchObject({ listId: "chores", itemId: "55900629-2026-11-09-0600" });
    expect(parseTaskId("google:x:y")).toBeNull();
    expect(parseTaskId("skylight:chores")).toBeNull();
    expect(parseTaskListId("skylight:7001")).toEqual({ provider: "skylight", listId: "7001" });
    expect(parseTaskListId("atlas:")).toBeNull();
  });

  it("scores title matches above notes / list matches and requires every word", () => {
    const t = { title: "Oat milk", notes: "the barista one", listName: "Groceries" };
    expect(taskMatchScore(t, queryWords("milk"))).toBeGreaterThan(taskMatchScore(t, queryWords("groceries")));
    expect(taskMatchScore(t, queryWords("oat barista"))).toBeGreaterThan(0);
    expect(taskMatchScore(t, queryWords("oat coffee"))).toBe(0);
  });

  it("filters due dates on the household day", () => {
    const tz = "America/Chicago";
    expect(matchesDue({ due: "2026-12-05" }, "overdue", "2026-12-06", tz)).toBe(true);
    expect(matchesDue({ due: "2026-12-06" }, "overdue", "2026-12-06", tz)).toBe(false);
    // 2026-12-07T03:00Z is still Dec 6 in Chicago.
    expect(matchesDue({ due: "2026-12-07T03:00:00Z" }, "today", "2026-12-06", tz)).toBe(true);
    expect(matchesDue({ due: "2026-12-12" }, "week", "2026-12-06", tz)).toBe(true);
    expect(matchesDue({}, "none", "2026-12-06", tz)).toBe(true);
  });
});

describe("providers", () => {
  it("lists Skylight chores + lists and every Home Assistant to-do entity with capabilities", async () => {
    const { lists, sources } = await listTaskLists(await taskCtx(owner, cid));
    expect(sources.every((s) => s.ok)).toBe(true);
    const byId = new Map(lists.map((l) => [l.id, l]));
    expect(byId.get("skylight:chores")?.capabilities).toMatchObject({ create: false, complete: true, due: true, assign: true });
    expect(byId.get("skylight:7001")).toMatchObject({ name: "Groceries", capabilities: { create: true, rename: false, notes: false } });
    expect(byId.get("home_assistant:todo.shopping_list")).toMatchObject({
      name: "Shopping List",
      capabilities: { create: true, rename: true, notes: true, dueTime: true },
    });
    // Atlas to-dos only while Atlas is the canonical list.
    expect([...byId.keys()].some((k) => k.startsWith("atlas:"))).toBe(false);
  });

  it("searches across providers with one query", async () => {
    const ctx = await taskCtx(owner, cid);
    const r = await searchTasks(ctx, { q: "milk" });
    expect(r.tasks.map((t) => [t.provider, t.title])).toEqual(
      expect.arrayContaining([
        ["skylight", "Oat milk"],
        ["home_assistant", "Milk"],
      ]),
    );
    expect((await searchTasks(ctx, { q: "paper towels" })).tasks).toHaveLength(0);
    const withDone = await searchTasks(ctx, { q: "paper towels", includeDone: true });
    expect(withDone.tasks[0]).toMatchObject({ provider: "skylight", done: true });
  });

  it("reports a failing provider instead of hiding it, and still answers from the others", async () => {
    saveIntegration("home_assistant", { config: { baseUrl: "http://127.0.0.1:9" } });
    __resetHaTaskCache();
    const r = await searchTasks(await taskCtx(owner, cid), { q: "milk" });
    expect(r.sources.find((s) => s.provider === "home_assistant")).toMatchObject({ ok: false });
    expect(r.tasks.map((t) => t.provider)).toEqual(["skylight"]);
  });

  it("reports Home Assistant lists that couldn't be read even when the entity list could", async () => {
    const ctx = await taskCtx(owner, cid);
    await searchTasks(ctx, { q: "milk" }); // warm the entity list
    __resetHaTaskCache();
    const { HomeAssistantClient } = await import("@/integrations/home-assistant/client");
    const spy = vi.spyOn(HomeAssistantClient, "todoItems").mockRejectedValue(new Error("timeout"));
    try {
      const r = await searchTasks(ctx, { q: "milk" });
      expect(r.sources.find((s) => s.provider === "home_assistant")).toMatchObject({ ok: false });
    } finally {
      spy.mockRestore();
    }
  });

  it("two concurrent adds of the same title to one Home Assistant list both succeed with their own undo", async () => {
    const ctx = await taskCtx(owner, cid);
    const [a, b] = await Promise.all([
      createTask(ctx, { list: "home_assistant:todo.shopping_list", title: "Twine" }),
      createTask(ctx, { list: "home_assistant:todo.shopping_list", title: "Twine" }),
    ]);
    expect(a.task!.id).not.toBe(b.task!.id);
    await undoTask(ctx, a.undoId!);
    await undoTask(ctx, b.undoId!);
    expect((await searchTasks(ctx, { q: "twine" })).tasks).toHaveLength(0);
  });

  it("a failed Skylight sync is reported even though the last snapshot still answers", async () => {
    const ctx = await taskCtx(owner, cid);
    getDb().update(schema.sourceSnapshots).set({ state: "error", error: "Skylight timed out" }).where(eq(schema.sourceSnapshots.source, "skylight")).run();
    const r = await searchTasks(ctx, { q: "milk", provider: "skylight" });
    expect(r.tasks.length).toBeGreaterThan(0);
    expect(r.sources[0]).toMatchObject({ provider: "skylight", ok: false });
  });

  it("a task changed elsewhere since the last search is read fresh before a complete / reopen", async () => {
    const ctx = await taskCtx(owner, cid);
    const milk = (await searchTasks(ctx, { q: "milk", provider: "home_assistant" })).tasks[0]!;
    // Completed through another path (e.g. the Todos page) while the search result is cached.
    const { HomeAssistantClient, haConn } = await import("@/integrations/home-assistant/client");
    await HomeAssistantClient.callService(haConn(), "todo", "update_item", { entity_id: "todo.shopping_list", item: "ha-1", status: "completed" });
    const reopened = await setTaskDone(ctx, milk.id, false);
    expect(reopened.message).not.toBe("Already open");
    expect(reopened.task?.done).toBe(false);
  });

  it("lists that can't remove items take no adds (an add must be undoable)", async () => {
    const { HomeAssistantClient } = await import("@/integrations/home-assistant/client");
    const real = HomeAssistantClient.states;
    const spy = vi
      .spyOn(HomeAssistantClient, "states")
      .mockImplementation(async (c) =>
        (await real(c)).map((st) => (st.entity_id === "todo.shopping_list" ? { ...st, attributes: { ...st.attributes, supported_features: 1 | 4 } } : st)),
      );
    try {
      __resetHaTaskCache();
      const ctx = await taskCtx(owner, cid);
      const { lists } = await listTaskLists(ctx, "home_assistant");
      expect(lists[0]!.capabilities.create).toBe(false);
      await expect(createTask(ctx, { list: "home_assistant:todo.shopping_list", title: "Wick" })).rejects.toMatchObject({ code: "unsupported" });
    } finally {
      spy.mockRestore();
      __resetHaTaskCache();
    }
  });

  it("undo needs the provider's write permission at the time of the undo", async () => {
    const ctx = await taskCtx(owner, cid);
    const made = await createTask(ctx, { list: "home_assistant:todo.shopping_list", title: "Lamp oil" });
    const viewer = { ...owner, capabilities: new Set([...owner.capabilities].filter((c) => c !== "todos.edit")) };
    await expect(undoTask(await taskCtx(viewer, cid), made.undoId!)).rejects.toMatchObject({ code: "forbidden" });
    const noSky = { ...owner, capabilities: new Set([...owner.capabilities].filter((c) => c !== "skylight.write")) };
    await expect(undoTask(await taskCtx(noSky, cid), "skylight:abcdef123")).rejects.toMatchObject({ code: "forbidden" });
    await undoTask(ctx, made.undoId!);
  });

  it("Home Assistant: create, edit, complete with readback, each audited and undoable", async () => {
    const ctx = await taskCtx(owner, cid);
    const made = await createTask(ctx, { list: "home_assistant:todo.shopping_list", title: "Batteries", notes: "AA", due: "2026-12-10" });
    expect(made.task).toMatchObject({ title: "Batteries", notes: "AA", due: "2026-12-10", done: false });
    expect(made.undoId).toMatch(/^task:/);
    const edited = await updateTask(ctx, { id: made.task!.id, title: "Spare batteries", due: "2026-12-11" });
    expect(edited.task).toMatchObject({ title: "Spare batteries", due: "2026-12-11" });
    const done = await setTaskDone(ctx, made.task!.id, true);
    expect(done.task?.done).toBe(true);
    expect((await setTaskDone(ctx, made.task!.id, true)).message).toBe("Already done");
    // Undo in reverse: reopen, restore title/due, remove the item.
    await undoTask(ctx, done.undoId!);
    await undoTask(ctx, edited.undoId!);
    let r = await searchTasks(ctx, { q: "batteries" });
    expect(r.tasks[0]).toMatchObject({ title: "Batteries", due: "2026-12-10", done: false });
    await undoTask(ctx, made.undoId!);
    r = await searchTasks(ctx, { q: "batteries", includeDone: true });
    expect(r.tasks).toHaveLength(0);
    await expect(undoTask(ctx, made.undoId!)).rejects.toMatchObject({ code: "not_undoable" });
    const audits = getDb().select().from(schema.auditLog).where(eq(schema.auditLog.action, "tasks.write")).all();
    expect(audits.filter((a) => a.result === "ok").length).toBeGreaterThanOrEqual(6);
    expect(JSON.stringify(audits)).not.toContain("Spare batteries"); // titles stay out of the audit log
  });

  it("Skylight lists: add + check + undo go through skylight_writes (same Undo as the Skylight page)", async () => {
    const ctx = await taskCtx(owner, cid);
    const before = (await skylightWrites()).length;
    const made = await createTask(ctx, { list: "skylight:7001", title: "Dish soap" });
    expect(made.undoId).toMatch(/^skylight:/);
    expect(made.task).toMatchObject({ provider: "skylight", listId: "7001", title: "Dish soap" });
    const checked = await setTaskDone(ctx, made.task!.id, true);
    expect(checked.task?.done).toBe(true);
    await undoTask(ctx, checked.undoId!);
    const w = (await skylightWrites()).slice(before);
    expect(w.map((x) => [x.method, x.path.replace(/\/\d+$/, "/<id>")])).toEqual([
      ["POST", "/api/frames/4418006/lists/7001/list_items"],
      ["PUT", "/api/frames/4418006/lists/7001/list_items/<id>"],
      ["PUT", "/api/frames/4418006/lists/7001/list_items/<id>"],
    ]);
    expect(w.map((x) => x.body)).toEqual([{ label: "Dish soap" }, { status: "completed" }, { status: "pending" }]);
    expect(getDb().select().from(schema.skylightWrites).all()).toHaveLength(3);
  });

  it("Skylight chores: completion uses the series id in the path, the occurrence in the body and no category_id", async () => {
    const ctx = await taskCtx(owner, cid);
    const r = await searchTasks(ctx, { list: "skylight:chores", limit: 100 });
    const recurring = r.tasks.find((t) => t.recurring && !t.done && /-\d{4}-\d{2}-\d{2}/.test(t.id) && t.assignee?.kind !== "up_for_grabs");
    expect(recurring).toBeTruthy();
    const before = (await skylightWrites()).length;
    await setTaskDone(ctx, recurring!.id, true);
    const [w] = (await skylightWrites()).slice(before);
    const itemId = parseTaskId(recurring!.id)!.itemId;
    expect(w!.path).toBe(`/api/frames/4418006/chores/${itemId.split("-")[0]}/completions`);
    expect(w!.body).toMatchObject({ status: "complete", instance_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    expect(w!.body).not.toHaveProperty("category_id");
    // Recurring chores can't be moved from here.
    await expect(updateTask(ctx, { id: recurring!.id, due: "2026-12-20" })).rejects.toMatchObject({ code: "recurring" });
  });

  it("refuses what a list can't do, and Skylight writes when they are off", async () => {
    const ctx = await taskCtx(owner, cid);
    await expect(createTask(ctx, { list: "skylight:chores", title: "Mow" })).rejects.toMatchObject({ code: "unsupported" });
    await expect(createTask(ctx, { list: "skylight:7001", title: "Soap", due: "2026-12-10" })).rejects.toMatchObject({ code: "unsupported" });
    saveIntegration("skylight", { config: { writes: "false" } });
    await expect(createTask(ctx, { list: "skylight:7001", title: "Soap" })).rejects.toMatchObject({ code: "read_only" });
  });

  it("Atlas to-dos when Atlas is the canonical list: create, then Undo removes an untouched create", async () => {
    saveIntegration("todos", { config: { provider: "jarvis" } });
    const ctx = await taskCtx(owner, cid);
    const { lists } = await listTaskLists(ctx, "atlas");
    expect(lists).toHaveLength(1);
    const made = await createTask(ctx, { list: "atlas:todos", title: "Call the plumber", due: "2026-12-08" });
    expect(made.task).toMatchObject({ provider: "atlas", title: "Call the plumber" });
    await undoTask(ctx, made.undoId!);
    expect(getDb().select().from(schema.localTodos).all()).toHaveLength(0);
  });
});

describe("owner API", () => {
  it("searches and checks off through /api/tasks with Undo", async () => {
    const res = await tasksRoute.GET(ownerReq("/api/tasks?q=milk&provider=home_assistant"), ctxArg);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { tasks: { id: string; title: string }[] };
    expect(body.tasks.map((t) => t.title)).toEqual(["Milk"]);
    const done = await completeRoute.POST(ownerReq("/api/tasks/complete", { method: "POST", body: { id: body.tasks[0]!.id } }), ctxArg);
    expect(done.status).toBe(200);
    const { undoId } = (await done.json()) as { undoId: string };
    const undo = await undoRoute.POST(ownerReq("/api/tasks/undo", { method: "POST", body: { undoId } }), ctxArg);
    expect(undo.status).toBe(200);
  });

  it("requires a session", async () => {
    const res = await tasksRoute.GET(new NextRequest("http://localhost/api/tasks?q=milk"), ctxArg);
    expect(res.status).toBe(401);
  });
});

describe("MCP tools", () => {
  it("are invisible and refused without the scope; todos.read lists the read tools only", async () => {
    const plain = mintAgentToken(owner, { name: "Chief", profile: "chiefofstaff", scopes: ["work.read", "work.write"] }, cid).token;
    expect((await toolNames(plain)).filter((x) => x.startsWith("jarvis_tasks_"))).toEqual([]);
    expect((await call(plain, "jarvis_tasks_search", { q: "milk" })).value.error).toBe("forbidden");
    const reader = mintAgentToken(owner, { name: "Reader", profile: "chiefofstaff", scopes: ["todos.read"] }, cid).token;
    expect((await toolNames(reader)).filter((x) => x.startsWith("jarvis_tasks_")).sort()).toEqual(["jarvis_tasks_list_lists", "jarvis_tasks_search"]);
    const r = await call(reader, "jarvis_tasks_search", { q: "milk" });
    expect(r.isError).toBe(false);
    expect(r.value.tasks.map((t: { provider: string }) => t.provider).sort()).toEqual(["home_assistant", "skylight"]);
    expect((await call(reader, "jarvis_tasks_create", { list: "home_assistant:todo.shopping_list", title: "Eggs" })).value.error).toBe("forbidden");
  });

  it("todos.write maps to the to-do and Skylight capabilities only (never admin or finance)", () => {
    const caps = capabilitiesForScopes(["todos.write"], owner.capabilities);
    expect([...caps].sort()).toEqual(
      ["skylight.view", "skylight.write", "todos.edit", "todos.view", "work.use"].filter((c) => owner.capabilities.has(c)).sort(),
    );
    expect(capabilitiesForScopes(["todos.read"], owner.capabilities).has("todos.edit")).toBe(false);
  });

  it("writes are attributed to the agent, and an agent can only undo its own", async () => {
    const writer = mintAgentToken(owner, { name: "Chief", profile: "chiefofstaff", scopes: ["todos.read", "todos.write"] }, cid).token;
    const other = mintAgentToken(owner, { name: "Dev", profile: "devchief", scopes: ["todos.read", "todos.write"] }, cid).token;
    const made = await call(writer, "jarvis_tasks_create", { list: "home_assistant:todo.shopping_list", title: "Eggs" });
    expect(made.isError).toBe(false);
    expect(getDb().select().from(schema.taskWrites).all()[0]!.via).toBe("agent:chiefofstaff");
    expect(getDb().select().from(schema.auditLog).where(eq(schema.auditLog.action, "tasks.write")).all()[0]!.actor).toBe("agent:chiefofstaff");
    expect((await call(other, "jarvis_tasks_undo", { undoId: made.value.undoId })).value.error).toBe("not_yours");
    const done = await call(writer, "jarvis_tasks_complete", { id: made.value.task.id });
    expect(done.value.task.done).toBe(true);
    expect((await call(writer, "jarvis_tasks_undo", { undoId: done.value.undoId })).isError).toBe(false);
    // The owner can undo the agent's create.
    await expect(undoTask(await taskCtx(owner, cid), made.value.undoId)).resolves.toMatchObject({ ok: true });
  });

  it("validates input strictly", async () => {
    const writer = mintAgentToken(owner, { name: "Chief", profile: "chiefofstaff", scopes: ["todos.write"] }, cid).token;
    expect((await call(writer, "jarvis_tasks_update", { id: "home_assistant:todo.shopping_list:ha-1" })).value.error).toBe("validation");
    expect((await call(writer, "jarvis_tasks_create", { list: "home_assistant:todo.shopping_list", title: "x", due: "next tuesday" })).value.error).toBe(
      "validation",
    );
    expect((await call(writer, "jarvis_tasks_complete", { id: "nope" })).value.error).toBe("validation");
  });
});
