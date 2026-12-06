import { expect, test, type Page } from "@playwright/test";
import { appPost } from "./helpers";

/**
 * Household tasks as first-class agent tools (docs/tasks.md): a token with todos.read + todos.write sees the
 * jarvis_tasks_* tools, searches Skylight + Home Assistant in one call, and adds / checks off / undoes a Home
 * Assistant to-do through Atlas (mock upstreams only; no Skylight writes, so the shared 12/min budget is untouched).
 * The word "Quillwort" is unique to this spec; names carry a nonce so retries and projects don't collide.
 */

type Rpc = { result: { isError?: boolean; structuredContent?: Record<string, unknown>; content: { text: string }[]; tools?: { name: string }[] } };

async function rpc(page: Page, token: string, method: string, params?: Record<string, unknown>) {
  const res = await page.request.post("/api/mcp", {
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    data: { jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  return (await res.json()) as Rpc;
}

async function tool<T = Record<string, unknown>>(page: Page, token: string, name: string, args: Record<string, unknown>) {
  const r = await rpc(page, token, "tools/call", { name, arguments: args });
  const value = JSON.parse(r.result.content[0]!.text) as T;
  expect(r.result.isError, JSON.stringify(value)).toBeFalsy();
  return value;
}

test("agent tools: search Skylight + Home Assistant, add / check off / undo a to-do", async ({ page }) => {
  const nonce = Date.now().toString(36);
  await page.goto("/home?view=list");
  const minted = await appPost(page, "/api/settings/agents/tokens", {
    name: `Quillwort ${nonce}`,
    profile: `e2etasks${nonce}`.slice(0, 30),
    scopes: ["todos.read", "todos.write"],
  });
  expect(minted.ok(), await minted.text()).toBeTruthy();
  const token = ((await minted.json()) as { token: string }).token;

  const list = await rpc(page, token, "tools/list");
  expect(list.result.tools!.map((t) => t.name).sort()).toEqual([
    "jarvis_tasks_complete",
    "jarvis_tasks_create",
    "jarvis_tasks_list_lists",
    "jarvis_tasks_search",
    "jarvis_tasks_undo",
    "jarvis_tasks_update",
  ]);

  const lists = await tool<{ lists: { id: string; provider: string; capabilities: { create: boolean } }[]; sources: { provider: string; ok: boolean }[] }>(
    page,
    token,
    "jarvis_tasks_list_lists",
    {},
  );
  expect(lists.sources.map((s) => s.provider)).toEqual(expect.arrayContaining(["skylight", "home_assistant"]));
  const shopping = lists.lists.find((l) => l.id === "home_assistant:todo.shopping_list");
  expect(shopping?.capabilities.create).toBe(true);

  const title = `Quillwort seeds ${nonce}`;
  const made = await tool<{ task: { id: string; title: string }; undoId: string }>(page, token, "jarvis_tasks_create", {
    list: "home_assistant:todo.shopping_list",
    title,
  });
  expect(made.task.title).toBe(title);

  const found = await tool<{ tasks: { id: string }[]; sources: { provider: string; ok: boolean }[] }>(page, token, "jarvis_tasks_search", {
    q: `quillwort ${nonce}`,
  });
  expect(found.tasks.map((t) => t.id)).toEqual([made.task.id]);
  expect(found.sources.find((s) => s.provider === "home_assistant")?.ok).toBe(true);

  const done = await tool<{ task: { done: boolean }; undoId: string }>(page, token, "jarvis_tasks_complete", { id: made.task.id });
  expect(done.task.done).toBe(true);
  await tool(page, token, "jarvis_tasks_undo", { undoId: done.undoId });
  await tool(page, token, "jarvis_tasks_undo", { undoId: made.undoId });
  const gone = await tool<{ tasks: unknown[] }>(page, token, "jarvis_tasks_search", { q: `quillwort ${nonce}`, includeDone: true });
  expect(gone.tasks).toHaveLength(0);

  // The owner API sees the same layer.
  const owner = await page.request.get(`/api/tasks?q=${encodeURIComponent("milk")}&provider=home_assistant`);
  expect(owner.ok(), await owner.text()).toBeTruthy();
});
