import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { appPost, expectNoHorizontalOverflow } from "./helpers";

/**
 * Home as the dashboard (docs/brief.md "Home"): the brief is Home for everyone who has it, with the questions
 * waiting on the person answered on the Today path, a hand-done task marked done there with Undo, the Atlas
 * call-out that sends to Atlas, and what is running now.
 */

const headers = { "x-jarvis-csrf": "1" };
const areas: string[] = [];
const decided: string[] = [];

test.afterEach(async ({ page }) => {
  for (const id of decided.splice(0)) await page.request.patch(`/api/work/items/${id}`, { data: { decision: null }, headers });
  for (const id of areas.splice(0)) await page.request.patch(`/api/work/items/${id}`, { data: { archived: true }, headers });
});

async function make(page: Page, body: Record<string, unknown>, patch?: Record<string, unknown>) {
  const r = await appPost(page, "/api/work/items", body);
  expect(r.ok(), await r.text()).toBeTruthy();
  const id = ((await r.json()) as { item: { id: string } }).item.id;
  if (patch) {
    const p = await page.request.patch(`/api/work/items/${id}`, { data: patch, headers });
    expect(p.ok(), await p.text()).toBeTruthy();
  }
  return id;
}

async function serious(page: Page) {
  // The brief's sections fade in as they land, and a section mid-fade reads as low contrast: check once all are in.
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="brief"] > *')].every((el) => getComputedStyle(el).opacity === "1"));
  const r = await new AxeBuilder({ page: page as never }).include("main").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  return r.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map(
      (v) =>
        `${v.id}: ${v.nodes
          .map((n) => n.target.join(" "))
          .slice(0, 3)
          .join(" | ")}`,
    );
}

const today = (page: Page) => page.getByRole("region", { name: /^(Today|Done for today)$/ });

test("a question waiting on you is answered on the Today path, with Undo", async ({ page }) => {
  const nonce = Date.now().toString(36);
  await page.goto("/home?view=list");
  const area = await make(page, { kind: "area", title: `Kestrel yard ${nonce}` });
  areas.push(area);
  const item = await make(
    page,
    { kind: "thread", title: `Kestrel gate ${nonce}`, parentId: area },
    { decision: { question: `Paint the kestrel gate ${nonce}?`, choices: ["Green", "Grey"] } },
  );
  decided.push(item);

  await page.goto("/home");
  const path = today(page);
  const ask = path.getByTestId("decision-row").filter({ hasText: `Paint the kestrel gate ${nonce}?` });
  await expect(ask).toBeVisible();
  await expect(path.getByText("Needs your answer").first()).toBeVisible();
  // The Next up card doesn't ask it a second time.
  await expect(page.getByTestId("brief-row-next").getByText(`Kestrel gate ${nonce}`)).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  expect(await serious(page)).toEqual([]);

  await ask.getByRole("button", { name: /: Green$/ }).click();
  const receipt = path.getByTestId("decision-receipt").filter({ hasText: "Green" });
  await expect(receipt).toBeVisible();
  await expect
    .poll(async () =>
      ((await (await page.request.get("/api/work/decisions")).json()) as { entries: { itemId?: string }[] }).entries.some((e) => e.itemId === item),
    )
    .toBe(false);

  await receipt.getByRole("button", { name: /^Undo/ }).click();
  await expect(path.getByTestId("decision-row").filter({ hasText: `Paint the kestrel gate ${nonce}?` })).toBeVisible();
  await expect
    .poll(async () =>
      ((await (await page.request.get("/api/work/decisions")).json()) as { entries: { itemId?: string }[] }).entries.some((e) => e.itemId === item),
    )
    .toBe(true);
});

test("a task you do by hand is marked done from the path, and Undo puts it back", async ({ page }) => {
  const nonce = Date.now().toString(36);
  await page.goto("/home?view=list");
  const area = await make(page, { kind: "area", title: `Wren shed ${nonce}` });
  areas.push(area);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const title = `Oil the wren shed hinge ${nonce}`;
  const item = await make(page, { kind: "thread", title, parentId: area }, { nextAction: "Find the oil can", status: "in_progress", targetDate: yesterday });
  areas.push(item);

  // Its Home card, as the selector made it; the brief leads with it (the rules brief's own picks depend on the
  // rest of the day, so the pick is set here, and everything else is real).
  const home = (await (await page.request.get("/api/home")).json()) as { now: { sourceId: string }[]; later: Record<string, { sourceId: string }[]> };
  const action = [...home.now, ...Object.values(home.later).flat()].find((a) => a.sourceId === `target:${item}`) as { id: string; title: string } | undefined;
  expect(action, "the task's Home card").toBeTruthy();
  await page.route(/\/api\/brief$/, async (route) => {
    const res = await route.fetch();
    const view = (await res.json()) as { brief: { first?: unknown; then: unknown[] } };
    view.brief.first = { actionId: action!.id, title, why: "Past its target date", step: "Find the oil can", state: "open", action };
    view.brief.then = [];
    await route.fulfill({ response: res, json: view });
  });

  await page.goto("/home");
  const path = today(page);
  const done = path.getByRole("button", { name: `Mark done: ${title}` });
  await expect(done).toBeVisible();
  // Marking it done is the one thing to do now: the page's only primary.
  await expect(page.locator("main .k-btn-primary")).toHaveCount(1);
  await expect(done).toHaveClass(/k-btn-primary/);
  await done.click();
  await expect
    .poll(async () => ((await (await page.request.get(`/api/work/items/${item}`)).json()) as { item: { status: string } }).item.status)
    .toBe("settled");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect
    .poll(async () => ((await (await page.request.get(`/api/work/items/${item}`)).json()) as { item: { status: string } }).item.status)
    .toBe("in_progress");
});

/** Atlas's thread for the call-out test, in the browser only: each worker's data has no Atlas area of its own. */
async function stubAtlas(page: Page) {
  const at = new Date().toISOString();
  const session = { id: "callout-test", title: "Portfolio coordinator", pinned: true, archived: false };
  await page.route("**/api/work/coordinator/global", (route) =>
    route.fulfill({
      json: {
        area: { id: "portfolio", title: "Portfolio" },
        scope: "global",
        agent: { requested: "chiefofstaff", profile: "chiefofstaff", routed: true, reason: "routed" },
        sessionId: session.id,
        sessionTitle: session.title,
        pinned: true,
        excluded: false,
        prompt: null,
        lastRunAt: null,
      },
    }),
  );
  await page.route("**/api/hermes/sessions/callout-test**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === "POST") return route.fulfill({ json: { runId: "callout-run", status: "queued" } });
    if (path.endsWith("/area")) return route.fulfill({ json: { enabled: false } });
    if (path.endsWith("/execution"))
      return route.fulfill({ json: { sessionId: session.id, parent: null, records: [], sources: [{ source: "transcript", state: "ok" }], fetchedAt: at } });
    if (path.endsWith("/files") || path.endsWith("/links-panel")) return route.fulfill({ json: { files: [], links: [] } });
    return route.fulfill({ json: { session, children: [], links: [], timeline: [] } });
  });
}

test("the Atlas call-out sends what you type to Atlas", async ({ page }, info) => {
  await stubAtlas(page);
  await page.goto("/home");
  const callout = page.getByTestId("home-callout");
  const field = callout.getByRole("textbox", { name: "Ask Atlas" });
  const send = callout.getByRole("button", { name: "Send to Atlas" });
  await expect(send).toBeDisabled();
  const text = `What should I start with today ${Date.now().toString(36)}?`;
  // Typing before hydration leaves React's state empty and Send disabled; fill again until Send wakes.
  await expect(async () => {
    await field.fill(text);
    await expect(send).toBeEnabled({ timeout: 1000 });
  }).toPass();
  const sent = page.waitForRequest((r) => r.method() === "POST" && /\/api\/hermes\/sessions\/[^/]+\/runs$/.test(new URL(r.url()).pathname));
  await send.click();
  expect(((await sent).postDataJSON() as { input: string }).input).toBe(text);
  await expect(field).toHaveValue("");
  const panel = info.project.name === "desktop" ? page.getByRole("complementary", { name: "Atlas" }) : page.getByRole("dialog", { name: "Atlas" });
  await expect(panel).toBeVisible();
});

const iso = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString();
const run = (seq: number, state: string, itemTitle: string, extra: Record<string, unknown> = {}) => ({
  id: `run-${seq}`,
  ref: `R-${seq}`,
  seq,
  itemId: `item-${seq}`,
  itemTitle,
  profile: "devchief",
  title: `${itemTitle} run`,
  state,
  stalled: false,
  summary: null,
  prUrl: null,
  parentRunId: null,
  parentRef: null,
  pipeline: [],
  lock: null,
  interruptedAt: null,
  startedAt: iso(30),
  updatedAt: iso(2),
  finishedAt: null,
  noticeCount: 0,
  ...extra,
});
const runs = (rows: unknown[]) => ({ runs: rows, events: [], lastLooked: { chat: null, needs: null, running: null, changes: null, context: null } });

test("what is running now shows as chips linking to each task, and nothing while nothing runs", async ({ page }) => {
  await page.route(/\/api\/coordinator\/runs(?:\?.*)?$/, (route) => route.fulfill({ json: runs([run(1, "done", "Finished thing")]) }));
  await page.goto("/home");
  await expect(page.getByTestId("brief")).toBeVisible();
  await expect(page.getByTestId("home-running")).toHaveCount(0);

  await page.unroute(/\/api\/coordinator\/runs(?:\?.*)?$/);
  await page.route(/\/api\/coordinator\/runs(?:\?.*)?$/, (route) =>
    route.fulfill({
      json: runs([
        run(3, "running", "Sort the photo backup"),
        run(4, "waiting", "Draft the school form"),
        run(5, "running", "A step", { parentRunId: "run-3" }),
      ]),
    }),
  );
  await page.reload();
  const strip = page.getByTestId("home-running");
  await expect(strip.getByRole("heading", { name: "Running now" })).toBeVisible();
  const chips = strip.getByRole("link");
  await expect(chips).toHaveCount(2);
  await expect(chips.first()).toHaveAccessibleName("Draft the school form: waiting on you (R-4)");
  await expect(chips.first()).toHaveAttribute("href", "/areas?item=item-4");
  await expect(chips.nth(1)).toHaveAccessibleName("Sort the photo backup: running (R-3)");
  await expectNoHorizontalOverflow(page);
  expect(await serious(page)).toEqual([]);
});
