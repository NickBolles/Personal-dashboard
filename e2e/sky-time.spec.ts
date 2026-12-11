import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { countMarks, type SkyView } from "../lib/sky";
import { localTimeToInstant } from "../lib/time";
import { expectNoHorizontalOverflow } from "./helpers";

const captures = process.env.SKY_CAPTURE_DIR;

/** Controlled completion-source fixtures, rendered by the real BriefSky/SkyMarks/Hotspot. Not a mock board. */
async function completionFixture(page: Page, dense = false) {
  const response = await page.request.get("/api/brief");
  expect(response.ok()).toBeTruthy();
  const brief = await response.json();
  // Exercise the existing all-picks-done constellation, without mutating server settlement state.
  if (brief.brief.first) brief.brief.first.state = "done";
  for (const pick of brief.brief.then) pick.state = "done";
  await page.route(/\/api\/brief(?:\?.*)?$/, (r) => r.fulfill({ json: brief }));
  const date = brief.date as string;
  const timezone = brief.timezone as string;
  const entries = dense
    ? Array.from({ length: 60 }, (_, i) => ({ id: `star:work:dense-${i}`, title: `Same-time completion ${i}`, hour: "14:00", observed: false }))
    : [
        { id: "star:todos:midnight", title: "Atlas todo completed after midnight", hour: "00:15", observed: false },
        { id: "star:work:morning", title: "Settled morning work", hour: "06:00", observed: false },
        { id: "star:skylight:observed", title: "Skylight chore first observed done", hour: "10:00", observed: true },
        { id: "star:todos:afternoon", title: "Google Task completed afternoon", hour: "14:00", observed: false },
        { id: "star:work:evening", title: "Settled evening work", hour: "18:00", observed: false },
        { id: "star:todos:night", title: "Atlas todo completed before midnight", hour: "23:45", observed: false },
      ];
  const marks: SkyView["marks"] = entries.map((e) => ({
    id: e.id,
    kind: "star",
    title: e.title,
    detail: "Controlled completion-source test fixture",
    at: localTimeToInstant(date, e.hour, timezone).toISOString(),
    timeBasis: e.observed ? "observed" : "completed",
    href: `/areas?item=${encodeURIComponent(e.id)}`,
  }));
  const sky: SkyView = { date, timezone, generatedAt: brief.generatedAt ?? new Date().toISOString(), marks, counts: countMarks(marks) };
  await page.route("**/api/home/sky*", (r) => r.fulfill({ json: sky }));
  await page.goto("/brief");
  await expect(page.locator(".sky-mark[data-kind=star] > button").first()).toBeVisible();
  return sky;
}

async function positions(page: Page) {
  return page.locator(".sky-mark[data-kind=star]").evaluateAll((els) =>
    els.map((el) => ({
      name: el.querySelector("button")?.getAttribute("aria-label"),
      x: (el as HTMLElement).style.left,
      y: (el as HTMLElement).style.top,
    })),
  );
}

async function expectNoSkyHeaderOverlap(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        // What a reader sees: the header's buttons and the line boxes of its text (not the empty
        // part of the flex-1 text column, which spans the row on phones).
        const obstacles: DOMRect[] = [];
        for (const el of Array.from(document.querySelectorAll(".brief-sky-top > *"))) {
          if (el.matches("button, a, [role=button]")) {
            obstacles.push(el.getBoundingClientRect());
            continue;
          }
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          const range = document.createRange();
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            if (!n.textContent?.trim()) continue;
            range.selectNodeContents(n);
            obstacles.push(...Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0));
          }
        }
        if (!obstacles.length) return ["no header obstacles measured"];
        return Array.from(document.querySelectorAll(".sky-mark > button"))
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return obstacles.some((o) => r.left < o.right && r.right > o.left && r.top < o.bottom && r.bottom > o.top);
          })
          .map((el) => el.getAttribute("aria-label"));
      }),
    )
    .toEqual([]);
}

test("completion anchors survive reload and resize, retain details and input interactions", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const sky = await completionFixture(page);
  const before = await positions(page);
  expect(before.length).toBeGreaterThan(2);
  for (const p of before) {
    const m = sky.marks.find((m) => `Done: ${m.title}` === p.name)!;
    const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: sky.timezone, hour: "2-digit", hourCycle: "h23" }).format(new Date(m.at)));
    expect(Number.parseFloat(p.x)).toBeCloseTo(4 + (92 * (hour + (m.title.includes("midnight") ? (hour ? 0.75 : 0.25) : 0))) / 24, 1);
  }
  await page.reload();
  await expect.poll(() => positions(page)).toEqual(before);
  await page.setViewportSize({ width: 706, height: 822 });
  await expect.poll(async () => (await positions(page)).length).toBeGreaterThan(2);
  const resized = await positions(page);
  for (const p of resized) {
    const same = before.find((q) => q.name === p.name);
    if (same) expect(p.x).toBe(same.x);
  }
  await page.setViewportSize({ width: 412, height: 915 });
  const star = page.locator(".sky-mark[data-kind=star] > button").first();
  const name = await star.getAttribute("aria-label");
  const card = page.getByRole("dialog", { name: name! });
  await star.hover();
  await expect(card).toBeVisible();
  await expect(card).toContainText(/\d{4}.*\d{1,2}:\d{2}:\d{2}/);
  await expect(card.getByRole("link", { name: "Open the task" })).toHaveAttribute("href", /\/areas\?item=/);
  await page.mouse.move(1, 1);
  await expect(card).toBeHidden();
  await star.tap();
  await expect(card).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await page.getByRole("link", { name: "Brief settings" }).focus();
  for (let i = 0; i < 60 && !(await star.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Shift+Tab");
  await expect(star).toBeFocused();
  await expect(card).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(card.getByRole("link", { name: "Open the task" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await expect(star).toBeFocused();
  await page.getByRole("button", { name: /what the marks mean/ }).click();
  await expect(page.locator(".sky-key-panel")).toContainText("midnight to midnight");
  await expect(page.locator(".sky-key-panel")).toContainText("not exact completion");
  const observed = page.getByRole("button", { name: "Done: Skylight chore first observed done" });
  await observed.tap();
  await expect(page.getByRole("dialog", { name: "Done: Skylight chore first observed done" })).toContainText("First observed done, not exact completion");
  await page.keyboard.press("Escape");
  await expectNoHorizontalOverflow(page);
  const axe = await new AxeBuilder({ page: page as never }).include(".brief-sky").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
});

test("dense same-time stars are omitted, never shifted in time; counts remain honest", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await completionFixture(page, true);
  const points = await positions(page);
  expect(points.length).toBeGreaterThan(0);
  expect(points.length).toBeLessThan(60);
  for (const p of points) expect(Number.parseFloat(p.x)).toBeCloseTo(4 + (92 * 14) / 24, 1);
  await expect(page.getByRole("button", { name: /what the marks mean/ })).toContainText("60 done");
  await expect(page.getByRole("group", { name: "Today so far" })).toContainText("marks not drawn");
});

test("real component completion fixtures at owner and required widths in both themes and 200% reflow", async ({ browser, page }) => {
  test.setTimeout(180000);
  const storageState = await page.context().storageState();
  for (const width of [368, 706, 320, 412, 1000, 1440]) {
    for (const theme of ["light", "dark"] as const) {
      const context = await browser.newContext({
        storageState,
        baseURL: test.info().project.use.baseURL,
        viewport: { width, height: width === 706 ? 822 : 915 },
        hasTouch: width < 900,
        isMobile: width < 600,
        reducedMotion: "reduce",
        colorScheme: theme,
      });
      const shot = await context.newPage();
      await shot.addInitScript((theme) => {
        localStorage.setItem("jarvis.theme", theme);
        document.documentElement.dataset.theme = theme;
      }, theme);
      await completionFixture(shot);
      await shot.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
      }, theme);
      await expectNoHorizontalOverflow(shot);
      await expectNoSkyHeaderOverlap(shot);
      if (captures) {
        fs.mkdirSync(captures, { recursive: true });
        fs.writeFileSync(
          path.join(captures, `completion-${width}-${theme}.json`),
          JSON.stringify(
            { width, theme, fixture: "controlled completion sources, existing picks done (no server writes)", positions: await positions(shot) },
            null,
            2,
          ),
        );
        await shot.screenshot({ path: path.join(captures, `completion-${width}-${theme}.png`), fullPage: true, animations: "disabled" });
      }
      if (width === 368) {
        await shot.getByRole("button", { name: "Done: Skylight chore first observed done" }).tap();
        await expect(shot.getByRole("dialog", { name: "Done: Skylight chore first observed done" })).toBeVisible();
        await expect(shot.getByRole("dialog", { name: "Done: Skylight chore first observed done" })).toContainText("not exact completion");
        await expectNoHorizontalOverflow(shot);
        await expectNoSkyHeaderOverlap(shot);
        if (captures) await shot.screenshot({ path: path.join(captures, `completion-368-${theme}-observed.png`), animations: "disabled" });
        await shot.keyboard.press("Escape");
      }
      if (width === 320) {
        await shot.evaluate(() => {
          document.documentElement.style.fontSize = "200%";
        });
        await shot.getByRole("button", { name: /what the marks mean/ }).click();
        await expectNoHorizontalOverflow(shot);
        await expectNoSkyHeaderOverlap(shot);
        if (captures) await shot.screenshot({ path: path.join(captures, `completion-320-${theme}-text200.png`), fullPage: true, animations: "disabled" });
        await shot.locator(".sky-mark[data-kind=star] > button").first().tap();
        await expect(shot.getByRole("dialog")).toBeVisible();
        await expect(shot.getByRole("dialog")).toContainText("Recorded completion time");
        await expectNoHorizontalOverflow(shot);
        await expectNoSkyHeaderOverlap(shot);
        if (captures) await shot.screenshot({ path: path.join(captures, `completion-320-${theme}-text200-details.png`), animations: "disabled" });
      }
      await context.close();
    }
  }
});
