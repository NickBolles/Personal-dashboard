/**
 * Home's sky (docs/brief.md "The sky"): which marks today gets, from Atlas'
 * own tables and the cached sources, with the day boundary in the household
 * time zone; and the pure placement the page uses for them.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { startMockServer } from "../mock-upstreams/server.mjs";
import { __setTestDatabase, getDb, schema } from "@/server/db";
import { claimInstance, createSession, userById } from "@/server/auth";
import { createPerson } from "@/server/people";
import { saveIntegration } from "@/integrations/store";
import { demoPresets } from "@/integrations/demo";
import type { IntegrationKind } from "@/integrations/registry";
import { updatePreferences } from "@/server/settings";
import { refreshSource } from "@/server/sources";
import { insertBrief } from "@/server/brief/store";
import { skyFor } from "@/server/brief/sky";
import { decideInsight, listInsights } from "@/server/insights/store";
import * as skyRoute from "@/app/api/home/sky/route";
import { countsLine, hashId, newIds, placeMarks } from "@/lib/sky";
import { clusterArc } from "@/components/brief/sky";
import type { NextAction } from "@/lib/contracts";

let server: Server;
let owner: string;
let partner: string;

// Noon in Chicago (CDT) on June 15: the local day runs 05:00Z June 15 to 05:00Z June 16.
const NOW = new Date("2026-06-15T17:00:00Z");
const me = () => userById(owner)!;
let n = 0;
const id = (p: string) => `${p}_${++n}`;

function item(values: Partial<typeof schema.workItems.$inferInsert> & { title: string; kind?: string }) {
  const row = { id: id("wk"), userId: owner, kind: "project", status: "captured", ...values } as typeof schema.workItems.$inferInsert;
  getDb().insert(schema.workItems).values(row).run();
  return row.id;
}

function decision(itemId: string, values: Partial<typeof schema.decisions.$inferInsert>) {
  const row = {
    id: id("dc"),
    userId: owner,
    seq: n,
    itemId,
    question: "Which venue for the party?",
    raisedBy: "agent:planner",
    ...values,
  } as typeof schema.decisions.$inferInsert;
  getDb().insert(schema.decisions).values(row).run();
  return row.id;
}

/** Replace a source's cached actions, as a sync would have left them. */
function snapshot(source: "skylight" | "todos", actions: Partial<NextAction>[]) {
  const row = getDb().select().from(schema.sourceSnapshots).where(eq(schema.sourceSnapshots.source, source)).get()!;
  const data = JSON.parse(row.payload!) as { actions: NextAction[]; extra?: Record<string, unknown> };
  data.actions = actions.map(
    (a, i) =>
      ({
        id: `${source}:${a.sourceId ?? i}`,
        source,
        sourceId: String(i),
        status: "open",
        priorityReason: "today",
        updatedAt: NOW.toISOString(),
        fetchedAt: NOW.toISOString(),
        staleAfter: new Date(NOW.getTime() + 3_600_000).toISOString(),
        href: `/${source}`,
        title: "Untitled",
        ...a,
      }) as NextAction,
  );
  data.extra = { ...data.extra, homeHidden: [] };
  getDb()
    .update(schema.sourceSnapshots)
    .set({ payload: JSON.stringify(data) })
    .where(eq(schema.sourceSnapshots.source, source))
    .run();
}

async function call(userId: string | null, query = "") {
  const headers: Record<string, string> = {};
  if (userId) headers.cookie = `jarvis_session=${createSession(userId).token}`;
  const req = new NextRequest(new URL(`/api/home/sky${query}`, "http://jarvis.test"), { headers });
  const res = await (skyRoute.GET as (r: NextRequest, c: { params: Promise<object> }) => Promise<Response>)(req, { params: Promise.resolve({}) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

beforeAll(async () => {
  server = startMockServer({ port: 0 });
  await new Promise((r) => server.once("listening", r));
  process.env.JARVIS_MOCK_UPSTREAM_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  __setTestDatabase();
  owner = claimInstance({ setupCode: "TESTCODE", name: "Nick", passcode: "synthetic-pass" });
  updatePreferences({ timezone: "America/Chicago", onboarding: { completedAt: new Date().toISOString() } });
  for (const [k, p] of Object.entries(demoPresets()!)) saveIntegration(k as IntegrationKind, { enabled: true, config: p!.config, secrets: p!.secrets });
  partner = createPerson({ name: "Sam", username: "sam", role: "adult", passcode: "synthetic-pass" }, owner).id;
  for (const s of ["skylight", "todos"] as const) await refreshSource(s).catch(() => undefined);
});

afterAll(() => server?.close());

beforeEach(() => {
  const db = getDb();
  db.delete(schema.decisions).run();
  db.delete(schema.workItems).run();
  db.delete(schema.insights).run();
  db.delete(schema.briefs).run();
  db.delete(schema.sourceCompletions).run();
  snapshot("skylight", []);
  snapshot("todos", []);
});

describe("sky marks", () => {
  it("gives a star for work settled today in Central time, not yesterday's late finish", () => {
    const area = item({ kind: "area", title: "Home", settings: JSON.stringify({ color: "ok" }) });
    item({ title: "Fix the gate", parentId: area, status: "settled", completedAt: "2026-06-15T05:10:00Z" });
    item({ title: "Late last night", parentId: area, status: "settled", completedAt: "2026-06-15T04:50:00Z" });
    item({ title: "Tonight", parentId: area, status: "settled", completedAt: "2026-06-16T04:55:00Z" });
    const sky = skyFor(me(), { now: NOW });
    expect(sky.date).toBe("2026-06-15");
    const stars = sky.marks.filter((m) => m.kind === "star").map((m) => m.title);
    expect(stars).toEqual(["Fix the gate", "Tonight"]);
    const gate = sky.marks.find((m) => m.title === "Fix the gate")!;
    expect(gate.area).toEqual({ title: "Home", color: "ok" });
    expect(gate.href).toBe(`/areas?item=${gate.id.split(":").pop()}`);
    // Yesterday's sky has the late finish.
    expect(skyFor(me(), { now: NOW, date: "2026-06-14" }).marks.map((m) => m.title)).toEqual(["Late last night"]);
  });

  it("leaves no star for work done and reopened the same day, or dropped", () => {
    item({ title: "Reopened", status: "reopened", completedAt: "2026-06-15T15:00:00Z" });
    item({ title: "Dropped", status: "abandoned", completedAt: "2026-06-15T15:00:00Z" });
    item({ kind: "area", title: "An area", status: "settled", completedAt: "2026-06-15T15:00:00Z" });
    expect(skyFor(me(), { now: NOW }).marks).toEqual([]);
  });

  it("leaves out work under an archived area", () => {
    const area = item({ kind: "area", title: "Old", archived: true });
    item({ title: "Hidden", parentId: area, status: "settled", completedAt: "2026-06-15T15:00:00Z" });
    expect(skyFor(me(), { now: NOW }).marks).toEqual([]);
  });

  it("gives a dot in the area's colour for each question answered today", () => {
    const area = item({ kind: "area", title: "Family", settings: JSON.stringify({ color: "wn" }) });
    const party = item({ title: "Birthday party", parentId: area, status: "in_progress" });
    decision(party, { state: "answered", answeredChoice: "The park", answeredAt: "2026-06-15T14:00:00Z" });
    decision(party, { state: "defaulted", answeredChoice: "Saturday", answeredAt: "2026-06-15T16:00:00Z", question: "Which day?" });
    decision(party, { state: "answered", answeredAt: "2026-06-14T14:00:00Z", question: "Yesterday's" });
    decision(party, { state: "open", question: "Still open" });
    const dots = skyFor(me(), { now: NOW }).marks.filter((m) => m.kind === "decision");
    expect(dots.map((d) => [d.title, d.detail, d.area?.color])).toEqual([
      ["Which venue for the party?", "You chose: The park", "wn"],
      ["Which day?", "Went with the default: Saturday", "wn"],
    ]);
  });

  it("gives a glow for each insight still waiting, and archiving one puts its glow out", () => {
    insertBrief({
      userId: owner,
      date: "2026-06-15",
      jobId: null,
      model: null,
      basedOn: [],
      doc: {
        headline: "A quiet day",
        blocks: [
          { id: "b1", kind: "insight", title: "Mornings go to email" },
          { id: "b2", kind: "idea", text: "Batch the errands" },
          { id: "b3", kind: "watch", title: "Not an insight" },
        ],
      },
    } as never);
    // The brief's cards become insights when the list is first read (or when a build saves them).
    const { insights } = listInsights(me(), { now: NOW });
    const glows = () =>
      skyFor(me(), { now: NOW })
        .marks.filter((m) => m.kind === "insight")
        .map((g) => [g.title, g.detail, g.href])
        .sort();
    expect(glows()).toEqual([
      ["Batch the errands", "Idea", "/insights"],
      ["Mornings go to email", "Noticed", "/insights"],
    ]);
    decideInsight(me(), insights.find((i) => i.title === "Batch the errands")!.id, { action: "archive" }, "t", NOW);
    expect(glows()).toEqual([["Mornings go to email", "Noticed", "/insights"]]);
  });

  it("gives a star for Skylight chores and Google Tasks checked off today, timed by the first sync that saw them", () => {
    snapshot("skylight", [
      { sourceId: "c1", title: "Feed the cat", status: "completed", updatedAt: "2026-06-15T16:59:00Z" },
      { sourceId: "c2", title: "Still open", status: "open" },
    ]);
    getDb()
      .insert(schema.sourceCompletions)
      .values({ id: "sc1", source: "skylight", sourceId: "c1", day: "2026-06-15", title: "Feed the cat", completedAt: "2026-06-15T13:00:00Z" })
      .run();
    snapshot("todos", [
      { sourceId: "t1", title: "Buy milk", status: "completed", completedAt: "2026-06-15T15:30:00Z", updatedAt: "2026-06-15T16:30:00Z" },
      { sourceId: "t2", title: "Done last week", status: "completed", completedAt: "2026-06-08T15:30:00Z" },
    ]);
    const stars = skyFor(me(), { now: NOW }).marks.filter((m) => m.kind === "star");
    expect(stars.map((s) => [s.id, s.at])).toEqual([
      ["star:skylight:c1", "2026-06-15T13:00:00Z"],
      ["star:todos:t1", "2026-06-15T15:30:00Z"],
    ]);
    expect(stars.map((s) => s.timeBasis)).toEqual(["observed", "completed"]);
  });

  it("never uses due, updated or sync timestamps as a completion day", () => {
    snapshot("skylight", [{ sourceId: "unknown", title: "No observation", status: "completed", updatedAt: NOW.toISOString() }]);
    snapshot("todos", [
      { sourceId: "unknown", title: "No completion stamp", status: "completed", updatedAt: NOW.toISOString(), dueAt: NOW.toISOString() },
      { sourceId: "invalid", title: "Invalid stamp", status: "completed", completedAt: "not-a-time" },
      { sourceId: "date-only", title: "No completion clock", status: "completed", completedAt: "2026-06-16" },
      { sourceId: "different", title: "Yesterday, edited today", status: "completed", completedAt: "2026-06-14T17:00:00Z", updatedAt: NOW.toISOString() },
    ]);
    item({ title: "No settled time", status: "settled" });
    item({ title: "Invalid settled time", status: "settled", completedAt: "not-a-time" });
    expect(skyFor(me(), { now: NOW }).marks).toEqual([]);
  });

  it("serves the sky to people with the brief, and checks the date", async () => {
    item({ title: "Fix the gate", status: "settled", completedAt: new Date().toISOString() });
    const ok = await call(owner);
    expect(ok.status).toBe(200);
    expect(ok.body.counts).toMatchObject({ star: 1 });
    expect((await call(owner, "?date=yesterday")).status).toBe(400);
    expect((await call(partner)).status).toBe(403);
    expect((await call(null)).status).toBe(401);
  });
});

describe("sky placement", () => {
  const marks = Array.from({ length: 16 }, (_, i) => ({ id: `star:work:wk_${i}`, at: `2026-06-15T${String(6 + i).padStart(2, "0")}:00:00Z` }));
  const avoid = [{ x0: 0, y0: 0, x1: 58, y1: 40 }];

  it("puts the same ids in the same places every time", () => {
    expect(placeMarks(marks, { avoid })).toEqual(placeMarks([...marks].reverse(), { avoid }));
    expect(hashId("star:work:wk_1")).toBe(hashId("star:work:wk_1"));
  });

  it("keeps marks off the text and inside the sky", () => {
    for (const p of placeMarks(marks, { avoid }).values()) {
      expect(p.x >= 0 && p.x <= 58 && p.y >= 0 && p.y <= 40).toBe(false);
      expect(p.x).toBeGreaterThanOrEqual(4);
      expect(p.y).toBeLessThanOrEqual(92);
    }
  });

  it("never moves a mark already showing when a new one arrives later", () => {
    const before = placeMarks(marks.slice(0, 12), { avoid });
    const after = placeMarks(marks, { avoid });
    for (const [k, p] of before) expect(after.get(k)).toEqual(p);
  });

  it("with the size known, keeps every pair of marks a tap apart and leaves out what has no room", () => {
    const size = { w: 320, h: 180 };
    const many = Array.from({ length: 80 }, (_, i) => ({
      id: `star:work:many_${i}`,
      at: `2026-06-15T${String(10 + Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}:00Z`,
    }));
    const placed = [...placeMarks(many, { avoid, size, minPx: 28 }).values()];
    expect(placed.length).toBeGreaterThan(5);
    expect(placed.length).toBeLessThan(many.length);
    for (const [i, a] of placed.entries())
      for (const b of placed.slice(i + 1)) expect(Math.hypot(((a.x - b.x) * size.w) / 100, ((a.y - b.y) * size.h) / 100)).toBeGreaterThanOrEqual(27.9);
    // Still stable: the first twelve keep their places when more arrive.
    const before = placeMarks(many.slice(0, 12), { avoid, size });
    const after = placeMarks(many, { avoid, size });
    for (const [k, p] of before) expect(after.get(k)).toEqual(p);
  });

  it("groups calendar dots and the sun that sit too close to tap apart", () => {
    const points = [
      { key: "a", t: 0.1 },
      { key: "b", t: 0.12 },
      { key: "sun", t: 0.5 },
      { key: "c", t: 0.51 },
      { key: "d", t: 0.9 },
    ];
    expect(clusterArc(points, { w: 360, h: 52 })).toEqual([["a", "b"], ["sun", "c"], ["d"]]);
    expect(clusterArc(points, { w: 4000, h: 52 })).toEqual([["a"], ["b"], ["sun"], ["c"], ["d"]]);
    expect(clusterArc(points, null)).toHaveLength(5);
  });

  it("pops only ids not shown before", () => {
    expect([...newIds(["a", "b", "c"], ["a", "b"])]).toEqual(["c"]);
    expect([...newIds(["a"], null)]).toEqual(["a"]);
    expect([...newIds(["a"], ["a", "gone"])]).toEqual([]);
  });

  it("says the counts in words", () => {
    expect(countsLine({ star: 3, decision: 1, insight: 2, aurora: 0 })).toBe("3 done · 1 decision · 2 insights");
    expect(countsLine({ star: 0, decision: 0, insight: 1, aurora: 0 })).toBe("1 insight");
    expect(countsLine({ star: 1, decision: 0, insight: 0, aurora: 1 })).toBe("1 done · 1 commitment kept");
  });
});
