import { expect, test, type Page } from "@playwright/test";
import { appPost, expectNoHorizontalOverflow } from "./helpers";

/**
 * Sessions (objects plan): runs an agent registers over Atlas MCP show in the Sessions sheet, grouped by what they
 * need from you and scoped to the area the page stands in; a row opens the session view, whose Steer goes through
 * Atlas's one composer. A run's PR lands on Make by itself, where Revise asks Atlas for the next version.
 * Words ("Joinery", "Dovetail", "Rabbet", "Mitre") are unique to this spec; the area is archived and the token
 * revoked afterwards.
 */

type Minted = { token: string; view: { id: string } };

async function mcpCall(page: Page, token: string, name: string, args: Record<string, unknown>) {
  const res = await page.request.post("/api/mcp", {
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  const body = (await res.json()) as { result: { isError?: boolean; structuredContent: Record<string, unknown> } };
  expect(body.result.isError, JSON.stringify(body.result)).toBeFalsy();
  return body.result.structuredContent;
}

/**
 * Atlas's thread for this spec: a real conversation on the mock Hermes, named Atlas's by stubbing only which one it is.
 * Each worker's data has no Atlas area of its own, and without one the panel has no composer for Steer or Revise to fill.
 */
async function withAtlas(page: Page, nonce: string) {
  const created = await appPost(page, "/api/hermes/sessions", { title: `Joinery Atlas ${nonce}` });
  expect(created.ok(), await created.text()).toBeTruthy();
  const sid = ((await created.json()) as { id: string }).id;
  await page.route("**/api/work/coordinator/global", (route) =>
    route.fulfill({
      json: {
        area: { id: "portfolio", title: "Portfolio" },
        scope: "global",
        agent: { requested: "chiefofstaff", profile: "chiefofstaff", routed: true, reason: "routed" },
        sessionId: sid,
        sessionTitle: "Atlas",
        pinned: true,
        excluded: false,
        prompt: null,
        lastRunAt: null,
      },
    }),
  );
}

let areaId: string | null = null;
let minted: Minted | null = null;
test.afterEach(async ({ page }) => {
  if (minted) await page.request.delete(`/api/settings/agents/tokens/${minted.view.id}`, { headers: { "x-jarvis-csrf": "1" } });
  if (areaId) await page.request.patch(`/api/work/items/${areaId}`, { data: { archived: true }, headers: { "x-jarvis-csrf": "1" } });
  minted = null;
  areaId = null;
});

async function seed(page: Page, nonce: string, pr: number) {
  await page.goto("/home");
  const a = await appPost(page, "/api/work/items", { kind: "area", title: `Joinery ${nonce}` });
  expect(a.ok(), await a.text()).toBeTruthy();
  areaId = ((await a.json()) as { item: { id: string } }).item.id;
  const it = await appPost(page, "/api/work/items", { kind: "thread", title: `Dovetail jig ${nonce}`, parentId: areaId });
  expect(it.ok(), await it.text()).toBeTruthy();
  const itemId = ((await it.json()) as { item: { id: string } }).item.id;
  const m = await appPost(page, "/api/settings/agents/tokens", {
    name: `Joinery bot ${nonce}`,
    profile: `ses${nonce}`.slice(0, 30),
    scopes: ["work.read", "runs.write", "decisions.write"],
  });
  expect(m.ok(), await m.text()).toBeTruthy();
  minted = (await m.json()) as Minted;
  const start = async (title: string) => (await mcpCall(page, minted!.token, "jarvis_run_start", { itemId, title })) as { runId: string; ref: string };

  const waits = await start(`Rabbet the back ${nonce}`);
  await mcpCall(page, minted.token, "jarvis_run_update", { runId: waits.runId, state: "waiting", summary: "Needs a depth" });
  await mcpCall(page, minted.token, "jarvis_raise_decision", {
    itemId,
    runId: waits.ref,
    question: `Cut the rabbet 6 mm deep ${nonce}?`,
    choices: ["6 mm", "9 mm"],
  });
  const runs = await start(`Mitre the frame ${nonce}`);
  await mcpCall(page, minted.token, "jarvis_run_update", { runId: runs.runId, state: "running", summary: "Cutting the second corner" });
  const done = await start(`Glue the carcass ${nonce}`);
  await mcpCall(page, minted.token, "jarvis_run_update", {
    runId: done.runId,
    state: "done",
    summary: "Glued and clamped",
    prUrl: `https://github.com/example/joinery/pull/${pr}`,
  });
  return { itemId, waits, runs, done };
}

test("Sessions sheet groups an area's sessions; a row opens its view, where Steer fills Atlas's composer", async ({ page }, info) => {
  const nonce = `${Date.now().toString(36)}${info.retry}${info.project.name.replace(/\W/g, "")}`;
  await withAtlas(page, nonce);
  const { itemId, waits, runs, done } = await seed(page, nonce, (Date.now() % 900_000) + 1000 + info.retry);

  await page.goto(`/areas?item=${itemId}`);
  const button = page.getByTestId("sessions-button");
  // The badge counts what needs you in this area: the run that asked a question.
  await expect(button).toHaveAttribute("aria-label", "Sessions, 1 need you");
  await button.click();
  const sheet = page.getByTestId("sessions-sheet");
  await expect(sheet).toBeVisible();
  const row = (ref: string) => sheet.locator(`[data-session="${ref}"]`);
  await expect(sheet.getByRole("region", { name: "Needs you" }).locator(`[data-session="${waits.ref}"]`)).toContainText(`Cut the rabbet 6 mm deep ${nonce}?`);
  await expect(sheet.getByRole("region", { name: "Running" }).locator(`[data-session="${runs.ref}"]`)).toContainText("Cutting the second corner");
  await expect(sheet.getByRole("region", { name: "Recently ended" }).locator(`[data-session="${done.ref}"]`)).toBeVisible();
  await expect(row(waits.ref)).toContainText("Needs input");
  // Every area keeps them too.
  await sheet.getByRole("radio", { name: "Every area" }).click();
  await expect(row(runs.ref)).toBeVisible();
  await expectNoHorizontalOverflow(page);

  // A row opens the session view; the sheet steps away.
  await row(runs.ref).getByRole("link").first().click();
  await expect(page).toHaveURL(new RegExp(`/sessions/${runs.ref}$`));
  await expect(sheet).toHaveCount(0);
  const head = page.getByTestId("session-head");
  await expect(head).toContainText(`Mitre the frame ${nonce}`);
  await expect(head).toContainText("Running");
  await expect(head.getByRole("link", { name: `Dovetail jig ${nonce}` })).toBeVisible();
  await page.getByRole("button", { name: `Steer ${runs.ref}`, exact: true }).click();
  await expect(page.getByTestId("gc-scope")).toContainText(`Mitre the frame ${nonce}`);
});

test("A task's follow-up card shows what the waiting run said, and Reply opens the task's own chat with the run named", async ({ page }, info) => {
  const nonce = `${Date.now().toString(36)}${info.retry}${info.project.name.replace(/\W/g, "")}`;
  const { itemId } = await seed(page, nonce, (Date.now() % 900_000) + 1000 + info.retry);
  // A run that hands back with a report and no question: the card leads with it.
  const back = (await mcpCall(page, minted!.token, "jarvis_run_start", { itemId, title: `Plane the lid ${nonce}` })) as { runId: string; ref: string };
  await mcpCall(page, minted!.token, "jarvis_run_update", { runId: back.runId, state: "waiting", summary: `Lid planed flat ${nonce}; which finish?` });

  await page.goto(`/areas?item=${itemId}`);
  const card = page.getByTestId("task-follow-up");
  await expect(card).toContainText("Needs you");
  await expect(card).toContainText(`Plane the lid ${nonce}`);
  await expect(card.getByTestId("follow-up-said")).toContainText(`Lid planed flat ${nonce}; which finish?`);
  await expect(card).toContainText("Opens this task's chat. The answer comes back there.");
  // The run is named once: no second banner, no link off to another chat.
  await expect(page.getByTestId("item-escalation")).toHaveCount(0);
  await expect(card.getByRole("link")).toHaveCount(0);
  await expectNoHorizontalOverflow(page);

  await card.getByRole("button", { name: `Reply ${back.ref} in this task's chat` }).click();
  await expect(page.getByTestId("task-first-input")).toHaveValue(`About ${back.ref}: `);
  // Nothing was sent: the task still has no chat until the owner sends.
  const item = (await (await page.request.get(`/api/work/items/${itemId}`)).json()) as { item: { primarySessionId: string | null } };
  expect(item.item.primarySessionId).toBeNull();

  // The run's own page follows up in the same place.
  await page.goto(`/sessions/${back.ref}`);
  await expect(page.getByTestId("session-follow-up")).toHaveAttribute("href", `/areas?item=${itemId}&tab=chat&compose=1&about=${encodeURIComponent(back.ref)}`);
});

test("Make shelves a run's PR by itself; the artifact view marks it Draft with Undo, and Revise fills Atlas's composer", async ({ page }, info) => {
  const nonce = `${Date.now().toString(36)}${info.retry}${info.project.name.replace(/\W/g, "")}`;
  const pr = (Date.now() % 900_000) + 1000 + info.retry;
  await withAtlas(page, nonce);
  const { done } = await seed(page, nonce, pr);

  await page.goto("/make");
  await expect(page.getByRole("heading", { name: "Make", level: 1 })).toBeVisible();
  const shelf = page.getByTestId("make-shelf");
  await shelf.getByRole("button", { name: "Pull requests" }).click();
  const item = shelf.getByRole("link", { name: new RegExp(`Glue the carcass ${nonce}`) });
  await expect(item).toContainText(`Made by ${done.ref} for Dovetail jig ${nonce}`);
  await expectNoHorizontalOverflow(page);
  await item.click();

  await expect(page).toHaveURL(/\/make\/art_/);
  const head = page.getByTestId("artifact-head");
  await expect(head).toContainText(`Glue the carcass ${nonce}`);
  await expect(page.getByTestId("artifact-state")).toHaveText("Live");
  await expect(page.getByRole("link", { name: new RegExp(`example/joinery#${pr}`) })).toHaveAttribute("href", `https://github.com/example/joinery/pull/${pr}`);
  await expect(head.getByRole("link", { name: done.ref })).toHaveAttribute("href", `/sessions/${done.ref}`);

  await page.getByRole("radio", { name: "Draft" }).click();
  await expect(page.getByTestId("artifact-state")).toHaveText("Draft");
  await page.getByTestId("artifact-state-saved").getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("artifact-state")).toHaveText("Live");

  await page.getByLabel("What should change?").fill("squeeze out the glue");
  await page.getByRole("button", { name: "Revise", exact: true }).click();
  await expect(page.getByTestId("gc-input")).toHaveValue(new RegExp(`Revise the pr "Glue the carcass ${nonce}".*: squeeze out the glue`));
});

test("A task page lists each of its runs once, needs-you first, and what was made for it; its state reads in the plan's words", async ({ page }, info) => {
  const nonce = `${Date.now().toString(36)}${info.retry}${info.project.name.replace(/\W/g, "")}`;
  const { itemId, done } = await seed(page, nonce, (Date.now() % 900_000) + 1000 + info.retry);

  await page.goto(`/areas?item=${itemId}`);
  // The task's state as one of the plan's eight words; a run waits on the owner, another runs.
  await expect(page.getByTestId("task-state")).toHaveAttribute("data-plan-state", /^(needs|working)$/);

  // Each run is one row under Agents and sub-tasks (opened in place), not a second time under Sessions.
  const agents = page.getByTestId("item-agent-panel");
  const runRows = agents.getByTestId("agent-run");
  await expect(runRows).toHaveCount(3);
  await expect(runRows.first()).toContainText(`Rabbet the back ${nonce}`);
  await expect(runRows.filter({ hasText: `Mitre the frame ${nonce}` })).toContainText("Cutting the second corner");
  await expect(runRows.filter({ hasText: `Glue the carcass ${nonce}` })).toHaveCount(1);
  await expect(page.getByTestId("task-sessions")).toHaveCount(0);
  // The run that asked a question is answered on its decision card, not followed up as well.
  await expect(page.getByTestId("task-follow-up")).toHaveCount(0);

  // The PR the finished run opened is on the task's Made and linked, opening its page on Make.
  const made = page.getByTestId("work-links").getByTestId("artifact-row");
  await expect(made).toContainText(`Glue the carcass ${nonce}`);
  await expect(made).toContainText(`Made by ${done.ref}`);
  await expect(made.getByRole("link", { name: `Glue the carcass ${nonce}` })).toHaveAttribute("href", /^\/make\/art_/);
  await expectNoHorizontalOverflow(page);
});
