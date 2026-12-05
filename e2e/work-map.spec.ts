import { expect, test, type Page } from "@playwright/test";
import { appPost, pickOption } from "./helpers";

/**
 * Work from Atlas batch 1: /map (area rollups → drill-down with filters) and
 * the Decisions inbox (answer → activity row + Undo). Titles use
 * Pelican/Marigold/Heron/Osprey/Gannet words no other spec uses.
 */

async function make(page: Page, body: Record<string, unknown>, patch?: Record<string, unknown>) {
  const r = await appPost(page, "/api/work/items", body);
  expect(r.ok(), await r.text()).toBeTruthy();
  const id = ((await r.json()) as { item: { id: string } }).item.id;
  if (patch) {
    const p = await page.request.patch(`/api/work/items/${id}`, { data: patch, headers: { "x-jarvis-csrf": "1" } });
    expect(p.ok(), await p.text()).toBeTruthy();
  }
  return id;
}

async function seed(page: Page, nonce: string) {
  const area = await make(page, { kind: "area", title: `Pelican wharf ${nonce}` });
  const project = await make(page, { kind: "project", title: `Marigold dock ${nonce}`, parentId: area });
  const heron = await make(page, { kind: "thread", title: `Heron ledger ${nonce}`, parentId: project }, { nextAction: "Count the crates", status: "ready" });
  const osprey = await make(page, { kind: "thread", title: `Osprey beacon ${nonce}`, parentId: project }, { tags: ["pelicanlight"] });
  const gannet = await make(
    page,
    { kind: "thread", title: `Gannet sail ${nonce}`, parentId: project },
    { decision: { question: `Gannet sail colour ${nonce}?`, choices: ["Teal", "Coral"] } },
  );
  return { area, project, heron, osprey, gannet };
}

test("map: area rollups, drill-down and filters", async ({ page }) => {
  const nonce = Date.now().toString(36);
  await page.goto("/home?view=list");
  const ids = await seed(page, nonce);
  // "Map is Areas": /map is a bookmark alias of the /areas landing.
  await page.goto("/map");
  await expect(page).toHaveURL(/\/areas$/);
  await expect(page.getByRole("heading", { level: 1, name: "Areas" })).toBeVisible();

  const card = page.getByTestId("map-area-card").filter({ hasText: `Pelican wharf ${nonce}` });
  await expect(card).toBeVisible();
  await expect(card).toContainText("1 Blocked on you");
  await expect(card).toContainText("1 Next");
  await expect(card).toContainText("1 Backlog");

  // Areas v2: the drill-down is the Board tab (swapped in place, no navigation).
  const tabs = page.getByRole("tablist", { name: "Views" });
  await tabs.getByRole("tab", { name: "Board" }).click();
  await expect(page).toHaveURL(/\/areas\?tab=board$/);
  // The area filter scopes the drill-down to that area (tapping the card opens the area itself).
  await pickOption(page, "Filter by area", `Pelican wharf ${nonce}`);
  const tree = page.getByTestId("map-tree");
  await expect(tree.locator("details.mp-area")).toHaveCount(1);
  // Projects start collapsed; open one to drill in.
  const heronRow = page.getByTestId("map-row").filter({ hasText: `Heron ledger ${nonce}` });
  await expect(heronRow).toBeHidden();
  await tree
    .locator("summary")
    .filter({ hasText: `Marigold dock ${nonce}` })
    .click();
  await expect(heronRow).toBeVisible();
  await expect(heronRow).toContainText("Next: Count the crates");
  // Inline status edit from a row (one Saved · Undo bar).
  await pickOption(page, `Status of Heron ledger ${nonce}`, "In progress");
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await tabs.getByRole("tab", { name: "Overview" }).click();
  await expect(card).toContainText("1 In flight");
  await tabs.getByRole("tab", { name: "Board" }).click();
  await pickOption(page, "Filter by area", `Pelican wharf ${nonce}`);

  // Search narrows (and opens the groups on the way).
  await page.getByLabel("Search the map").fill(`Osprey beacon ${nonce}`);
  await expect(page.getByTestId("map-row")).toHaveCount(1);
  await expect(page.getByTestId("map-row")).toContainText(`Osprey beacon ${nonce}`);
  await page.getByLabel("Search the map").fill("");

  // Status chip: only the item that waits on you.
  await pickOption(page, "Filter by status", "Blocked on you");
  await expect(page.getByTestId("map-row")).toHaveCount(1);
  await expect(page.getByTestId("map-row")).toContainText(`Gannet sail ${nonce}`);
  await expect(page.getByTestId("map-row")).toContainText("Needs you");

  // Tag chip.
  await pickOption(page, "Filter by status", "Any status");
  await pickOption(page, "Filter by tag", "#pelicanlight");
  await expect(page.getByTestId("map-row")).toHaveCount(1);
  await expect(page.getByTestId("map-row")).toContainText(`Osprey beacon ${nonce}`);
  await pickOption(page, "Filter by tag", "All tags");

  // Clean up the open decision so Today/other specs don't see it.
  const clear = await page.request.patch(`/api/work/items/${ids.gannet}`, { data: { decision: null }, headers: { "x-jarvis-csrf": "1" } });
  expect(clear.ok()).toBeTruthy();
});

test("areas landing: card opens the area in place, Back returns; /map redirects keep the query", async ({ page }) => {
  const nonce = `l${Date.now().toString(36)}`;
  await page.goto("/home?view=list");
  const ids = await seed(page, nonce);
  await page.goto("/areas");
  await expect(page.getByTestId("chief-of-staff")).toBeVisible();
  const card = page.getByTestId("map-area-card").filter({ hasText: `Pelican wharf ${nonce}` });
  await expect(card).toHaveAttribute("href", `/areas?item=${encodeURIComponent(ids.area)}`);
  await card.click();
  await expect(page).toHaveURL(new RegExp(`item=${ids.area}`));
  await expect(page.getByRole("heading", { name: `Pelican wharf ${nonce}` }).first()).toBeVisible();
  // Area → project → item, all in place.
  await page.getByText(`Marigold dock ${nonce}`, { exact: true }).first().click();
  await expect(page).toHaveURL(new RegExp(`item=${ids.project}`));
  // The project's Tasks section (the tree, hidden on a phone, lists the same title).
  await page.getByTestId("children-work").getByText(`Heron ledger ${nonce}`, { exact: true }).first().click();
  await expect(page).toHaveURL(new RegExp(`item=${ids.heron}`));
  await page.goto("/areas");
  await card.click();
  await expect(page).toHaveURL(new RegExp(`item=${ids.area}`));
  await page.goBack();
  await expect(page).toHaveURL(/\/areas$/);
  await expect(page.getByTestId("map-overview")).toBeVisible();
  // The Today work queue is one tap from the overview header.
  await page.getByTestId("work-queue-link").click();
  await expect(page).toHaveURL(/\/areas\/today$/);
  await expect(page.getByRole("heading", { level: 1, name: "Work today" })).toBeVisible();

  await page.goto(`/map?area=${ids.area}`);
  await expect(page).toHaveURL(new RegExp(`/areas\\?item=${ids.area}$`));
  await page.goto("/map?view=tree");
  await expect(page).toHaveURL(/\/areas\?view=tree$/);

  const clear = await page.request.patch(`/api/work/items/${ids.gannet}`, { data: { decision: null }, headers: { "x-jarvis-csrf": "1" } });
  expect(clear.ok()).toBeTruthy();
});

test("decisions: answer with one tap → activity row + undo, then answer from the card", async ({ page }) => {
  const nonce = `d${Date.now().toString(36)}`;
  await page.goto("/home?view=list");
  const { gannet } = await seed(page, nonce);
  await page.goto("/decisions");
  await expect(page.getByRole("heading", { level: 1, name: "Needs you" })).toBeVisible();
  const question = `Gannet sail colour ${nonce}?`;
  const row = page.getByTestId("decision-row").filter({ hasText: question });
  await expect(row).toBeVisible();

  await row.getByRole("button", { name: /: Coral$/ }).click();
  // The row becomes its receipt: what was asked, then what was answered.
  await expect(row).toBeHidden();
  const receipt = page.getByTestId("decision-receipt").filter({ hasText: question });
  await expect(receipt).toContainText("Coral");
  const activity = async () =>
    ((await page.request.get(`/api/work/activity?item=${gannet}`).then((r) => r.json())) as { items: { detail: string | null }[] }).items;
  await expect.poll(async () => (await activity()).some((a) => a.detail === `Decision: ${question} → Coral`)).toBe(true);
  // The answer is appended to the item, status unchanged (never settles).
  const item = (await page.request.get(`/api/work/items/${gannet}`).then((r) => r.json())) as { item: { summary: string; status: string; decision: unknown } };
  expect(item.item.summary).toContain(`Decision: ${question} → Coral`);
  expect(item.item.decision).toBeNull();
  expect(item.item.status).toBe("captured");

  // Undo brings the question back.
  await receipt.getByRole("button", { name: /^Undo D-\d+$/ }).click();
  await expect(row).toBeVisible();

  // The row opens the decision card in place. It has no text box of its own (free text goes through the
  // Atlas composer); a choice there answers in one tap too.
  await row.getByRole("button", { name: /^Open decision D-\d+:/ }).click();
  const card = page.getByTestId("decision-card").filter({ hasText: question });
  await expect(card).toBeVisible();
  await expect(card.getByRole("textbox")).toHaveCount(0);
  await expect(card.getByRole("button", { name: /^Something else/ })).toBeVisible();
  await card.getByRole("button", { name: "Teal", exact: true }).click();
  await expect(card).toBeHidden();
  await expect.poll(async () => (await activity()).some((a) => a.detail === `Decision: ${question} → Teal`)).toBe(true);
});
