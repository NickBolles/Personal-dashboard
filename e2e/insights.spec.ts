import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectNoHorizontalOverflow, mock } from "./helpers";

/**
 * Insights (docs/insights.md) against the mock Hermes: an AI brief's idea and honest take land in the
 * store; on /insights a card drags left to archive (with Undo), the right arrow puts it off, and two
 * picked steps of the idea become two tasks in Ready. Leaves AI and the brief off.
 */

async function api<T = unknown>(page: Page, method: "get" | "post" | "put" | "delete", path: string, data?: unknown): Promise<T> {
  const r = await page.request[method](path, { data: data ?? (method === "get" ? undefined : {}), headers: { "x-jarvis-csrf": "1" } });
  expect(r.ok(), `${method} ${path}: ${await r.text()}`).toBeTruthy();
  return (await r.json()) as T;
}

type Insight = { id: string; kind: string; title: string; status: string; steps: string[]; acted: { itemId: string }[] };
const IDEA = "Ten minutes on the week ahead";
const TAKE = "You said this matters. The week does not show it.";

const all = async (page: Page) => (await api<{ insights: Insight[] }>(page, "get", "/api/insights?status=all")).insights;
const one = async (page: Page, title: string) => (await all(page)).find((i) => i.title === title)!;

async function dragAcross(page: Page, card: Locator, dx: number) {
  const box = (await card.getByRole("heading", { level: 3 }).boundingBox())!;
  // Start near the edge the card moves away from, so the whole drag stays on screen at 320px.
  const x = dx < 0 ? box.x + box.width - 12 : box.x + 12;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 12 });
  await page.mouse.up();
}

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page, request }) => {
  await mock(request, "/reset");
  await api(page, "delete", "/api/brief/profile");
});
test.afterEach(async ({ page }) => {
  await api(page, "put", "/api/brief/settings", { ai: false });
  await api(page, "put", "/api/settings/ai", { enabled: false });
  await api(page, "delete", "/api/brief/profile");
});

test("archive by dragging, put off with the arrow key, and turn two steps into tasks", async ({ page }) => {
  // A note makes the mock write an honest take; every build has the idea.
  await api(page, "put", "/api/settings/ai", { enabled: true });
  await api(page, "put", "/api/brief/settings", { ai: true });
  await api(page, "post", "/api/brief/notes", { text: "Family dinner on Sundays" });
  await api(page, "post", "/api/brief/build", { clientKey: `ins-${Date.now()}` });
  await expect.poll(async () => (await api<{ build: { state: string } }>(page, "get", "/api/brief")).build.state, { timeout: 30_000 }).toBe("idle");
  await expect.poll(async () => (await all(page)).map((i) => i.title), { timeout: 10_000 }).toEqual(expect.arrayContaining([IDEA, TAKE]));

  // Start from just these two, waiting (a retry may find them archived or acted on).
  for (const i of await all(page)) {
    const keep = i.title === IDEA || i.title === TAKE;
    if (keep && i.status !== "open") await api(page, "post", `/api/insights/${i.id}`, { action: "reopen" });
    if (!keep && (i.status === "open" || i.status === "later")) await api(page, "post", `/api/insights/${i.id}`, { action: "archive" });
  }

  await page.goto("/insights");
  await expect(page.getByRole("heading", { level: 1, name: /^Week of / })).toBeVisible();
  const forYou = page.getByRole("region", { name: "For you" });
  const card = forYou.getByRole("article");
  await expect(card).toHaveCount(1);
  await expect(card.getByText("1 of 2")).toBeVisible();
  await expectNoHorizontalOverflow(page);
  const results = await new AxeBuilder({ page: page as never }).include("main").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

  // Whichever card is on top: a short drag springs back; past the threshold it is archived, and Undo brings it back.
  const top = forYou.getByRole("article");
  const label = (await top.getAttribute("aria-label"))!;
  const first = label.endsWith(IDEA) ? IDEA : TAKE;
  await dragAcross(page, top, -40);
  await expect(top).toHaveAttribute("aria-label", label);
  expect((await one(page, first)).status).toBe("open");
  await dragAcross(page, top, -160);
  await expect.poll(async () => (await one(page, first)).status).toBe("archived");
  await expect(top).not.toHaveAttribute("aria-label", label);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await one(page, first)).status).toBe("open");
  await expect(top).toHaveAttribute("aria-label", label);

  // The right arrow puts it off until tomorrow.
  await top.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("status").filter({ hasText: "comes back in tomorrow" })).toBeVisible();
  await expect.poll(async () => (await one(page, first)).status).toBe("later");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await one(page, first)).status).toBe("open");

  // Leave only the idea.
  await api(page, "post", `/api/insights/${(await one(page, TAKE)).id}`, { action: "archive" });

  // The idea: pick both steps and add them to Ready.
  await page.reload();
  const idea = forYou.getByRole("article", { name: `Idea: ${IDEA}` });
  await expect(idea).toBeVisible();
  const add = idea.getByRole("button", { name: "Add to Ready" });
  await expect(add).toBeDisabled();
  await idea.getByText("Pick the one day that is overfull").click();
  await idea.getByText("Move one thing off it").click();
  await idea.getByRole("button", { name: "Add 2 to Ready" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Added 2 to Ready" })).toBeVisible();
  await expect(forYou.getByText("All caught up")).toBeVisible();
  const acted = await one(page, IDEA);
  expect([acted.status, acted.acted.length]).toEqual(["acted", 2]);
  const week = await api<{ insights: { acted: number } }>(page, "get", "/api/insights/week");
  expect(week.insights.acted).toBeGreaterThanOrEqual(1);
  await expectNoHorizontalOverflow(page);
});

test("Focus reads the week's calendar, and Up next lists Ready tasks and what is coming", async ({ page }) => {
  const nonce = Date.now().toString(36);
  const area = await api<{ item: { id: string } }>(page, "post", "/api/work/items", { kind: "area", title: `Plover dunes ${nonce}` });
  const today = new Date().toISOString().slice(0, 10);
  const task = await api<{ item: { id: string } }>(page, "post", "/api/work/items", {
    kind: "thread",
    title: `Rake the plover path ${nonce}`,
    parentId: area.item.id,
  });
  const r = await page.request.patch(`/api/work/items/${task.item.id}`, {
    data: { nextAction: "Find the rake", status: "ready", targetDate: today },
    headers: { "x-jarvis-csrf": "1" },
  });
  expect(r.ok(), await r.text()).toBeTruthy();
  try {
    const ahead = await api<{
      focus: { byDay: { label: string; hours: number | null }[]; hours: number; mornings: { clear: number; of: number } } | null;
      upNext: { ready: { items: { title: string }[] } | null; coming: { title: string }[] };
    }>(page, "get", "/api/insights/ahead");
    // The mock calendars have events, so Focus has the working week; days still to come are empty.
    expect(ahead.focus?.byDay.map((d) => d.label)).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri"]);
    expect(ahead.upNext.ready?.items.map((i) => i.title)).toContain(`Rake the plover path ${nonce}`);

    await page.goto("/insights");
    const focus = page.getByTestId("ins-focus");
    await expect(focus.getByRole("heading", { name: "Focus" })).toBeVisible();
    await expect(focus.getByRole("list", { name: "Unbroken hours each working day this week" }).getByRole("listitem")).toHaveCount(5);
    // On a weekend every working day is past and before the mock calendar starts, so nothing is counted yet: the
    // summary says so (focusSummary). Assert what the page shows for the week the API reported, any day of the week.
    await expect(focus.getByText(ahead.focus!.mornings.of ? /between 8 and 6/ : /Nothing to measure yet this week/)).toBeVisible();
    const next = page.getByTestId("ins-next");
    await expect(next.getByRole("heading", { name: "Up next" })).toBeVisible();
    await expect(next.getByRole("link", { name: `Rake the plover path ${nonce}` })).toHaveAttribute("href", `/areas?item=${task.item.id}`);
    if (ahead.upNext.coming.length) await expect(next.getByText(ahead.upNext.coming[0]!.title, { exact: true }).first()).toBeVisible();
    else await expect(next.getByText("Nothing with a date or time in the next week.")).toBeVisible();
    await expectNoHorizontalOverflow(page);
    const results = await new AxeBuilder({ page: page as never }).include("main").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
  } finally {
    for (const id of [task.item.id, area.item.id])
      await page.request.patch(`/api/work/items/${id}`, { data: { archived: true }, headers: { "x-jarvis-csrf": "1" } });
  }
});
