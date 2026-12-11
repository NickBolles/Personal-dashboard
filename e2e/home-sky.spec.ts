import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers";
import { countMarks, type SkyView } from "../lib/sky";

/**
 * Home's sky (docs/brief.md "The sky"): a task settled today shows as a star
 * whose details open by mouse hover, by tap and by keyboard, the counts open
 * the key, and the calendar dots and sun are hotspots too.
 */

async function api<T = unknown>(page: Page, method: "get" | "post", path: string, data?: unknown): Promise<T> {
  const r = await page.request[method](path, { data: data ?? (method === "get" ? undefined : {}), headers: { "x-jarvis-csrf": "1" } });
  expect(r.ok(), `${method} ${path}: ${await r.text()}`).toBeTruthy();
  return (await r.json()) as T;
}

type Made = { item: { id: string } };

async function settleToday(page: Page, title: string) {
  const area = await api<Made>(page, "post", "/api/work/items", { kind: "area", title: `Sky ${title}` });
  const task = await api<Made>(page, "post", "/api/work/items", { kind: "thread", title, parentId: area.item.id });
  await api(page, "post", `/api/work/items/${encodeURIComponent(task.item.id)}/settle`, {});
}

test.describe.configure({ mode: "serial" });

test("a task finished today is a star: hover, tap and keyboard open its details", async ({ page }) => {
  const title = `Fix the gate ${Date.now().toString(36)}`;
  await settleToday(page, title);
  const sky = await api<SkyView>(page, "get", "/api/home/sky");
  expect(sky.marks.map((m) => m.title)).toContain(title);

  // Isolate this interaction test from demo tasks completed at the same late-night time.
  // The API-created task and its recorded timestamp remain real; crowded omission is tested in sky-time.spec.
  const own = sky.marks.filter((m) => m.title === title);
  await page.route("**/api/home/sky*", (r) => r.fulfill({ json: { ...sky, marks: own, counts: countMarks(own) } }));

  await page.goto("/brief");
  const marks = page.getByRole("group", { name: "Today so far" });
  const star = marks.getByRole("button", { name: `Done: ${title}` });
  await expect(star).toBeVisible();
  const card = page.getByRole("dialog", { name: `Done: ${title}` });

  // Mouse: hover opens, moving away closes.
  await star.hover();
  await expect(card).toBeVisible();
  await expect(card.getByRole("link", { name: "Open the task" })).toHaveAttribute("href", /^\/areas\?item=/);
  await page.mouse.move(2, 2);
  await expect(card).toBeHidden();

  // Tap: pins it open until a tap somewhere else.
  await star.tap();
  await expect(card).toBeVisible();
  await page.getByRole("heading", { level: 1 }).tap();
  await expect(card).toBeHidden();

  // Keyboard: Tab onto the mark opens it; Escape closes it and leaves focus on the mark.
  const settings = page.getByRole("link", { name: "Brief settings" });
  await settings.focus();
  for (let i = 0; i < 60 && !(await star.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Shift+Tab");
  await expect(star).toBeFocused();
  await expect(card).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await expect(star).toBeFocused();

  // The counts under the headline open the key.
  await page.getByRole("button", { name: /done.*: what the marks mean/ }).click();
  await expect(page.getByText("Hover or tap a mark to see what it is.")).toBeVisible();

  // The sun is a hotspot too.
  await expect(page.getByRole("button", { name: /^Now, / })).toBeAttached();

  await expectNoHorizontalOverflow(page);
  const results = await new AxeBuilder({ page: page as never }).include(".brief-sky").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
});

test("the sun says the weather and today's sunset, from Home Assistant", async ({ page }) => {
  await page.goto("/brief");
  // The mock Home Assistant reports 48.2 °F and sunny; sunset is worked out from its location.
  const sun = page.getByRole("button", { name: /^Now, / });
  await expect(sun).toHaveAccessibleName(/, 48° and sunny, sunset (at|was) \d{1,2}:\d{2}/);
  await sun.hover();
  const card = page.locator(".sky-pop").filter({ hasText: "48° and sunny" });
  await expect(card).toBeVisible();
  await expect(card.getByText(/^Sunset (at|was) \d{1,2}:\d{2}/)).toBeVisible();
  // It leads what is true right now, too.
  await expect(page.getByRole("list", { name: "Right now" })).toContainText("48° and sunny");
});
