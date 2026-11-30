import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers";

/**
 * Values, life balance and commitments (docs/values.md): values set in Settings → Values (weights must add up
 * to 100), the balance section on Insights, and a commitment added there and ticked to its target. Leaves no
 * values or commitments behind.
 */

async function api<T = unknown>(page: Page, method: "get" | "post" | "put" | "patch", path: string, data?: unknown): Promise<T> {
  const r = await page.request[method](path, { data: data ?? (method === "get" ? undefined : {}), headers: { "x-jarvis-csrf": "1" } });
  expect(r.ok(), `${method} ${path}: ${await r.text()}`).toBeTruthy();
  return (await r.json()) as T;
}

type Commitments = { today: string; commitments: { id: string; title: string }[] };

async function clean(page: Page) {
  await api(page, "put", "/api/values", { values: [] });
  for (const c of (await api<Commitments>(page, "get", "/api/commitments")).commitments)
    await api(page, "patch", `/api/commitments/${c.id}`, { archived: true });
}

test.describe.configure({ mode: "serial" });
test.beforeEach(async ({ page }) => clean(page));
test.afterEach(async ({ page }) => clean(page));

test("values: weights must add up to 100, then the balance on Insights reads them", async ({ page }) => {
  await page.goto("/settings/values");
  await expect(page.getByRole("heading", { level: 1, name: "Values" })).toBeVisible();
  await page.getByRole("button", { name: "Add a life area" }).click();
  await page.getByLabel("Life area").fill("Family");
  await page.getByLabel("Weight").fill("60");
  await page.getByRole("button", { name: "Add a life area" }).click();
  await page.getByLabel("Life area").nth(1).fill("Work");
  await page.getByLabel("Weight").nth(1).fill("30");
  await expect(page.getByText("The weights add up to 90; make them 100.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
  await page.getByLabel("Weight").nth(1).fill("40");
  await page.getByLabel("Calendars that count here").nth(1).fill("Work");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Values saved")).toBeVisible();
  const saved = await api<{ values: { lifeArea: string; weight: number; calendars: string[] }[] }>(page, "get", "/api/values");
  expect(saved.values.map((v) => [v.lifeArea, v.weight, v.calendars])).toEqual([
    ["Family", 60, []],
    ["Work", 40, ["Work"]],
  ]);
  await expectNoHorizontalOverflow(page);
  const axe = await new AxeBuilder({ page: page as never }).include("main").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

  await page.goto("/insights");
  const balance = page.getByTestId("ins-balance");
  await expect(balance.getByRole("heading", { name: "Life balance" })).toBeVisible();
  await expect(balance.getByRole("radiogroup", { name: "Period" })).toBeVisible();
  await balance.getByRole("radio", { name: "4 weeks" }).click();
  await expect(balance.getByRole("radio", { name: "4 weeks" })).toHaveAttribute("aria-checked", "true");
});

test("commitments: add one on Insights, tick it to its target, archive it", async ({ page }) => {
  await page.goto("/insights");
  const section = page.getByTestId("ins-commitments");
  await section.getByRole("button", { name: "Add a commitment" }).click();
  await section.getByLabel("What").fill("Read before bed");
  await section.getByLabel("Times a week").fill("1");
  await section.getByRole("button", { name: "Add", exact: true }).click();
  const item = section.getByRole("listitem").filter({ hasText: "Read before bed" });
  await expect(item).toContainText("0 of 1");

  // Today is the last day box this week.
  // The box follows the saved list (shown at once, taken back if the save fails), so click and then wait for it.
  const today = item.getByRole("checkbox").last();
  await today.click();
  await expect(today).toBeChecked();
  await expect(item).toContainText("1 of 1 · kept");
  await expectNoHorizontalOverflow(page);
  const axe = await new AxeBuilder({ page: page as never }).include("main").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

  // The sky on Home has its aurora for it.
  const sky = await api<{ marks: { kind: string; title: string }[] }>(page, "get", "/api/home/sky");
  expect(sky.marks.filter((m) => m.kind === "aurora").map((m) => m.title)).toEqual(["Read before bed"]);

  await item.getByRole("button", { name: "Archive: Read before bed" }).click();
  await expect(section.getByText("Read before bed")).toHaveCount(0);
});
