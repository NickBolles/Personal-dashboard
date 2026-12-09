import { expect, test, type Page } from "@playwright/test";
import { appPost } from "./helpers";

/**
 * Claude Duet ↔ Atlas (docs/duet.md), end to end over HTTP against the mock assistant: a requester token starts a
 * task, the task's agent reports and asks the requester a question, the requester sees a digest on its next call,
 * reads the feed once, answers into the task chat and asks Atlas for the task's status. The word "Quandong" is
 * unique to this spec; names carry a nonce so retries and projects don't collide.
 */

type Rpc = { result: { isError?: boolean; structuredContent?: Record<string, unknown>; content: { text: string }[] } };

async function call(page: Page, token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await page.request.post("/api/mcp", {
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  const r = (await res.json()) as Rpc;
  const value = JSON.parse(r.result.content[0]!.text) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  expect(r.result.isError, JSON.stringify(value)).toBeFalsy();
  return { value, extra: r.result.content.slice(1).map((c) => c.text) };
}

async function mint(page: Page, name: string, profile: string, scopes: string[]) {
  const res = await appPost(page, "/api/settings/agents/tokens", { name, profile, scopes });
  expect(res.ok(), await res.text()).toBeTruthy();
  return ((await res.json()) as { token: string }).token;
}

test("duet: a task's progress and questions reach the agent that started it", async ({ page }) => {
  const nonce = Date.now().toString(36);
  await page.goto("/home?view=list");
  const requester = await mint(page, `Quandong duet ${nonce}`, `e2eduet${nonce}`.slice(0, 30), ["work.read", "work.write", "runs.write", "tasks.run"]);

  const area = await appPost(page, "/api/work/items", { kind: "area", title: `Quandong ${nonce}` });
  expect(area.ok(), await area.text()).toBeTruthy();
  const areaId = ((await area.json()) as { item: { id: string } }).item.id;
  const created = await call(page, requester, "jarvis_create_item", { parentId: areaId, title: `Quandong orchard check ${nonce}` });
  const itemId = created.value.item.id as string;
  const started = await call(page, requester, "jarvis_start_task", { itemId, brief: "Count the quandong trees and report." });
  const { ref } = started.value as { ref: string };
  const worker = started.value.worker ?? "default";

  try {
    // The task's agent reports through its own token (runs are registered under the working profile).
    const workerToken = await mint(page, `Quandong worker ${nonce}`, worker, ["work.read", "runs.write"]);
    const ev = await call(page, workerToken, "jarvis_run_event", { runId: ref, type: "progress", moment: "found", summary: "Seven trees, two need netting" });
    expect(ev.value.runRef).toBe(ref);
    const asked = await call(page, workerToken, "jarvis_ask_requester", {
      runId: ref,
      question: "Net both now or wait for spring?",
      choices: ["Now", "Spring"],
    });

    // The requester's next call (any tool) carries the digest.
    const next = await call(page, requester, "jarvis_get_item", { id: itemId });
    expect(next.extra.join("\n")).toMatch(/^\[Atlas\] \d+ unread updates? on tasks you started: 1 question for you/);

    // The feed returns each update once.
    const feed = await call(page, requester, "jarvis_updates");
    const kinds = (feed.value.updates as { kind: string; itemId: string }[]).filter((u) => u.itemId === itemId).map((u) => u.kind);
    expect(kinds).toEqual(expect.arrayContaining(["progress", "question_for_you"]));
    expect(feed.value.openQuestions).toContain(asked.value.questionId);
    const again = await call(page, requester, "jarvis_updates");
    expect((again.value.updates as { kind: string }[]).filter((u) => u.kind === "question_for_you")).toEqual([]);

    // Status without bothering the task's agent.
    const status = await call(page, requester, "jarvis_task_status", { itemId });
    expect(status.value.task.id).toBe(itemId);
    expect(status.value.state).toBe("needs_your_answer");
    expect(status.value.questionsForYou[0].questionId).toBe(asked.value.questionId);

    // The answer goes into the task chat. Wait until the chat is between turns or still running (either delivers).
    await expect
      .poll(async () => {
        const res = await page.request.post("/api/mcp", {
          headers: { authorization: `Bearer ${requester}`, "content-type": "application/json" },
          data: {
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: "jarvis_answer_question", arguments: { questionId: asked.value.questionId, answer: "Now." } },
          },
        });
        const r = (await res.json()) as Rpc;
        return r.result.isError ? JSON.parse(r.result.content[0]!.text).error : JSON.parse(r.result.content[0]!.text).delivered;
      })
      .toMatch(/^(guidance|message|answered)$/);
    const after = await call(page, requester, "jarvis_task_status", { itemId });
    expect(after.value.questionsForYou).toEqual([]);
  } finally {
    // Leave nothing working for later specs: archive the area (agents can't, the owner can).
    await page.request.patch(`/api/work/items/${areaId}`, { data: { archived: true }, headers: { "x-jarvis-csrf": "1" } });
  }
});
