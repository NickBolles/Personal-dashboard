/**
 * Today's sky (the "constellation" on /brief): one Google event that reaches Atlas from both Skylight (synced family
 * calendar) and Home Assistant (Google integration) is ONE dot and ONE card, because both sources carry the same
 * Google event uid for the same interval. A different event with the same title and time stays separate.
 */
import { expect, test, type Page } from "@playwright/test";
import { MOCK_URL, mock } from "./helpers";
import { localMinutes, localTimeToInstant } from "../lib/time";

const H = { "x-jarvis-csrf": "1" };
let previous: { enabled: boolean; config: Record<string, string> } | undefined;

type Brief = { timezone: string; date: string; day?: { events: { id: string; title: string; startsAt: string }[] } };

async function shared(page: Page, body: Record<string, string>) {
  const r = await page.request.post(`${MOCK_URL}/__mock/calendar/shared`, { data: body });
  expect(r.ok(), await r.text()).toBe(true);
}

test.beforeEach(async ({ page, request }) => {
  previous = undefined;
  await mock(request, "/reset");
  const settings = await page.request.get("/api/integrations/skylight");
  expect(settings.ok()).toBe(true);
  const { enabled, config } = await settings.json();
  previous = { enabled, config };
  const configured = await page.request.put("/api/integrations/skylight", {
    headers: H,
    data: { enabled: true, config: { ...config, mode: "direct", frameId: "4418006" } },
  });
  expect(configured.ok(), await configured.text()).toBe(true);
});

test.afterEach(async ({ page, request }) => {
  await mock(request, "/reset");
  if (previous) {
    const restored = await page.request.put("/api/integrations/skylight", {
      headers: H,
      data: { enabled: previous.enabled, config: { ...previous.config, mode: previous.config.mode ?? "", frameId: previous.config.frameId ?? "" } },
    });
    expect(restored.ok()).toBe(true);
    await page.request.get("/api/sources/skylight");
    await page.request.get("/api/sources/home_assistant");
  }
});

test("a Google event both Skylight and Home Assistant report shows once in Today's sky", async ({ page }, testInfo) => {
  const before = (await (await page.request.get("/api/brief")).json()) as Brief;
  const tz = before.timezone;
  // Far from the mock's other events (16:30 dentist, 18:00 UTC soccer) and from the sun, so the dot gets its own hotspot.
  const hhmm = localMinutes(Date.now(), tz) < 13 * 60 ? "20:00" : "07:00";
  const start = localTimeToInstant(before.date, hhmm, tz);
  const end = new Date(start.getTime() + 45 * 60_000);
  const title = `Swim lessons ${Date.now().toString(36)}`;
  const at = { summary: title, start: start.toISOString(), end: end.toISOString() };
  await shared(page, { ...at, skylightId: "dup-e2e-1", skylightUid: "65i30dupe2e", haUid: "65i30dupe2e@google.com" });

  for (const s of ["skylight", "home_assistant"]) {
    const r = await page.request.get(`/api/sources/${s}`);
    expect(r.ok(), `${s}: ${await r.text()}`).toBe(true);
    const events = ((await r.json()) as { data?: { events?: { title: string }[] } }).data?.events ?? [];
    // Each source really does report it (this is the duplicate the merge must fold).
    expect(
      events.filter((e) => e.title === title),
      s,
    ).toHaveLength(1);
  }

  const brief = (await (await page.request.get("/api/brief")).json()) as Brief;
  expect((brief.day?.events ?? []).filter((e) => e.title === title)).toHaveLength(1);

  await page.goto("/brief");
  const dot = page.locator(".brief-arc").getByRole("button", { name: new RegExp(title) });
  await expect(dot).toHaveCount(1);
  await dot.click();
  const card = page.locator(".sky-pop").filter({ hasText: title });
  await expect(card).toHaveCount(1);
  await expect(card).toBeVisible();
  await expect(page.locator(".sky-pop-t", { hasText: title })).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath("sky-one-event.png") });
});

test("same title and time but a different Google event stays two", async ({ page }) => {
  const before = (await (await page.request.get("/api/brief")).json()) as Brief;
  const tz = before.timezone;
  const hhmm = localMinutes(Date.now(), tz) < 13 * 60 ? "20:00" : "07:00";
  const start = localTimeToInstant(before.date, hhmm, tz);
  const end = new Date(start.getTime() + 45 * 60_000);
  const title = `Swim lessons ${Date.now().toString(36)}`;
  await shared(page, {
    summary: title,
    start: start.toISOString(),
    end: end.toISOString(),
    skylightId: "dup-e2e-2",
    skylightUid: "aaa111",
    haUid: "bbb222@google.com",
  });
  for (const s of ["skylight", "home_assistant"]) expect((await page.request.get(`/api/sources/${s}`)).ok()).toBe(true);
  const brief = (await (await page.request.get("/api/brief")).json()) as Brief;
  expect((brief.day?.events ?? []).filter((e) => e.title === title)).toHaveLength(2);
});
