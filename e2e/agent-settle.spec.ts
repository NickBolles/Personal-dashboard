import { expect, test, type Page } from "@playwright/test";
import { appPost } from "./helpers";

/**
 * D-66: an agent settles its own finished work through MCP (docs/agent-tools.md "Settling your own work"), the owner
 * sees "Settled by agent" + the Activity row by @profile, and undoes it in one tap from Today. The Settings → Agents
 * switch turns it off. The word "Marquetry" is unique to this spec; titles carry a nonce so retries don't collide.
 */

type Rpc = { result: { isError?: boolean; content: { text: string }[] } };
const csrf = { "x-jarvis-csrf": "1" };

async function tool(page: Page, token: string, name: string, args: Record<string, unknown>) {
  const res = await page.request.post("/api/mcp", {
    headers: { authorization: ["Bearer", token].join(" "), "content-type": "application/json" },
    data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  const r = (await res.json()) as Rpc;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read arbitrary tool JSON
  return { isError: !!r.result.isError, value: JSON.parse(r.result.content[0]!.text) as Record<string, any> };
}

async function json<T>(page: Page, path: string, body: unknown) {
  const res = await appPost(page, path, body);
  expect(res.ok(), await res.text()).toBeTruthy();
  return (await res.json()) as T;
}

let areaId: string | null = null;

test.afterEach(async ({ page }) => {
  // Default back on (D-66), and the area out of every later spec's tree.
  await page.request.put("/api/settings/agents", { data: { agentSelfSettle: true }, headers: csrf });
  if (areaId) await page.request.patch(`/api/work/items/${areaId}`, { data: { archived: true }, headers: csrf });
  areaId = null;
});

test("agent settle: MCP settle shows as settled by the agent, Activity names it, Today undoes it; the switch turns it off", async ({ page }) => {
  const nonce = Date.now().toString(36);
  await page.goto("/home?view=list");
  const profile = `e2esettle${nonce}`.slice(0, 30);
  const minted = await json<{ token: string }>(page, "/api/settings/agents/tokens", {
    name: `Marquetry ${nonce}`,
    profile,
    scopes: ["work.read", "work.write", "runs.write", "decisions.write"],
  });
  const token = minted.token;
  const { item: area } = await json<{ item: { id: string } }>(page, "/api/work/items", { kind: "area", title: `Marquetry ${nonce}` });
  areaId = area.id;
  const made = await tool(page, token, "jarvis_create_item", { parentId: area.id, title: `Marquetry inlay ${nonce}` });
  expect(made.isError).toBe(false);
  const itemId = made.value.item.id as string;
  const run = await tool(page, token, "jarvis_run_start", { itemId, title: "Cut and glue the inlay" });
  expect(run.isError).toBe(false);

  // Settings → Agents switch off: refused, item untouched.
  await page.goto("/settings/agents");
  const sw = page.getByRole("checkbox", { name: /Agents may settle their own finished work/ });
  await expect(sw).toBeChecked();
  await sw.uncheck();
  await expect(sw).not.toBeChecked();
  const args = { itemId, runId: run.value.ref, summary: `Inlay glued and sanded ${nonce}`, evidence: { verification: "Flush to 0.1 mm" } };
  expect((await tool(page, token, "jarvis_settle", args)).value.error).toBe("self_settle_off");
  await sw.check();
  await expect(sw).toBeChecked();

  // An open decision blocks it.
  const d = await tool(page, token, "jarvis_raise_decision", { itemId, question: `Marquetry veneer ${nonce}?`, choices: ["Walnut", "Maple"] });
  expect(d.isError).toBe(false);
  expect((await tool(page, token, "jarvis_settle", args)).value.error).toBe("decision_open");
  // Only the owner answers it; then the agent may settle.
  await json(page, `/api/work/items/${itemId}/decision`, { answer: "Walnut" });

  // Settles.
  const settled = await tool(page, token, "jarvis_settle", args);
  expect(settled.isError, JSON.stringify(settled.value)).toBe(false);
  expect(settled.value.status).toBe("settled");

  await page.goto(`/areas?item=${itemId}`);
  await expect(page.getByText("Settled by agent")).toBeVisible();
  // Activity: the status row is by @profile, carries the evidence and is the one-tap Undo target.
  const act = (await (await page.request.get(`/api/work/activity?item=${itemId}`)).json()) as {
    items: { detail: string | null; via?: string; undoOpId: string | null }[];
  };
  const row = act.items.find((a) => a.detail?.includes(`Settled by @${profile}: Inlay glued and sanded ${nonce}`));
  expect(row, JSON.stringify(act.items.map((a) => a.detail))).toBeTruthy();
  expect(row!.via).toBe(profile);
  expect(row!.detail).toContain("verified: Flush to 0.1 mm");
  expect(row!.undoOpId).toBe(settled.value.undoOpId);

  // One tap on Today reopens it.
  await page.goto("/areas/today");
  const undo = page.getByRole("button", { name: `Undo settle: Marquetry inlay ${nonce}` });
  await expect(undo).toBeVisible();
  await undo.click();
  await expect(page.getByText("Reopened").first()).toBeVisible();
  await expect(undo).toHaveCount(0);
  const back = (await (await page.request.get(`/api/work/items/${itemId}`)).json()) as { item: { status: string; settledKind: string | null } };
  expect(back.item).toMatchObject({ status: "captured", settledKind: null });
});
