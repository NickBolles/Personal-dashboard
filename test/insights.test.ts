/**
 * Insights (docs/insights.md): the brief's insight, idea and callout cards kept as rows; Archive, Later,
 * Act (picked steps become tasks in Ready) and Reopen; and the Insights page's week.
 */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { __setTestDatabase, getDb, schema } from "@/server/db";
import { claimInstance, createSession, userById } from "@/server/auth";
import { createPerson } from "@/server/people";
import { updatePreferences } from "@/server/settings";
import { insertBrief, parseDoc } from "@/server/brief/store";
import { decideInsight, dedupeKey, insightWeek, insightsFromBrief, listInsights, weekStart } from "@/server/insights/store";
import { listItems } from "@/server/work/store";
import * as listRoute from "@/app/api/insights/route";
import * as actionRoute from "@/app/api/insights/[id]/route";
import * as weekRoute from "@/app/api/insights/week/route";
import type { BriefDoc } from "@/lib/brief";

let owner: string;
let partner: string;

// Noon in Chicago (CDT) on Wednesday June 17.
const NOW = new Date("2026-06-17T17:00:00Z");
const me = () => userById(owner)!;

function brief(date: string, blocks: readonly object[], createdAt = `${date}T12:00:00Z`) {
  const row = insertBrief({
    userId: owner,
    date,
    jobId: null,
    model: null,
    basedOn: [],
    doc: { v: 1, headline: "A day", lead: "", first: null, then: [], blocks: blocks as unknown as BriefDoc["blocks"] },
  });
  getDb().update(schema.briefs).set({ createdAt }).where(eq(schema.briefs.id, row.id)).run();
  return { ...row, createdAt };
}

const CARDS = [
  { id: "b1", kind: "insight", title: "Your best days start with nothing before 10", text: "Monday and Wednesday started clear." },
  { id: "b2", kind: "idea", title: "Batch the errands", steps: ["Make one list", "Go Saturday morning", "Ask Sam to come"] },
  { id: "b3", kind: "callout", text: "Work took the week" },
  { id: "b4", kind: "focus", title: "Not an insight" },
] as const;

async function call(mod: { GET?: unknown; POST?: unknown }, method: "GET" | "POST", path: string, userId: string | null, body?: unknown, params: object = {}) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-jarvis-csrf": "1" };
  if (userId) headers.cookie = `jarvis_session=${createSession(userId).token}`;
  const req = new NextRequest(new URL(path, "http://jarvis.test"), { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
  const fn = (method === "GET" ? mod.GET : mod.POST) as (r: NextRequest, c: { params: Promise<object> }) => Promise<Response>;
  const res = await fn(req, { params: Promise.resolve(params) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

beforeAll(() => {
  __setTestDatabase();
  owner = claimInstance({ setupCode: "TESTCODE", name: "Nick", passcode: "synthetic-pass" });
  updatePreferences({ timezone: "America/Chicago", onboarding: { completedAt: new Date().toISOString() } });
  partner = createPerson({ name: "Sam", username: "sam", role: "adult", passcode: "synthetic-pass" }, owner).id;
});

beforeEach(() => {
  const db = getDb();
  db.delete(schema.insights).run();
  db.delete(schema.briefs).run();
  db.delete(schema.workItems).run();
});

describe("insights from the brief", () => {
  it("keeps the insight, idea and callout cards, once each", () => {
    const b = brief("2026-06-17", [...CARDS]);
    expect(insightsFromBrief(owner, b, parseDoc(b))).toBe(3);
    // A second save of the same brief, or the first read, adds nothing.
    expect(insightsFromBrief(owner, b, parseDoc(b))).toBe(0);
    const { insights } = listInsights(me(), { now: NOW });
    expect(insights.map((i) => [i.kind, i.title, i.body]).sort()).toEqual([
      ["idea", "Batch the errands", ""],
      ["noticed", "Your best days start with nothing before 10", "Monday and Wednesday started clear."],
      ["take", "Work took the week", ""],
    ]);
    expect(insights.find((i) => i.kind === "idea")!.steps).toEqual(["Make one list", "Go Saturday morning", "Ask Sam to come"]);
    expect(insights.every((i) => i.briefId === b.id && i.date === "2026-06-17")).toBe(true);
  });

  it("takes today's brief in on first read, and a rebuilt brief updates a card still open", () => {
    brief("2026-06-17", [{ id: "b1", kind: "idea", title: "Batch the errands", steps: ["One"] }], "2026-06-17T12:00:00Z");
    expect(listInsights(me(), { now: NOW }).insights).toHaveLength(1);
    const again = brief("2026-06-17", [{ id: "x9", kind: "idea", title: "Batch the errands.", steps: ["One", "Two"] }], "2026-06-17T13:00:00Z");
    const [i] = listInsights(me(), { now: NOW }).insights;
    expect(i!.steps).toEqual(["One", "Two"]);
    expect([i!.briefId, i!.blockId]).toEqual([again.id, "x9"]);
  });

  it("never brings back one that was archived or acted on", () => {
    const b = brief("2026-06-17", [...CARDS]);
    insightsFromBrief(owner, b, parseDoc(b));
    const all = listInsights(me(), { now: NOW }).insights;
    decideInsight(me(), all.find((i) => i.kind === "noticed")!.id, { action: "archive" }, "t", NOW);
    decideInsight(me(), all.find((i) => i.kind === "idea")!.id, { action: "act", steps: [0] }, "t", NOW);
    const tomorrow = brief("2026-06-18", [...CARDS]);
    expect(insightsFromBrief(owner, tomorrow, parseDoc(tomorrow))).toBe(0);
    const left = listInsights(me(), { now: new Date("2026-06-18T17:00:00Z") }).insights;
    expect(left.map((i) => i.kind)).toEqual(["take"]);
  });

  it("the dedupe key ignores case and punctuation", () => {
    expect(dedupeKey("idea", "Batch the errands!")).toBe(dedupeKey("idea", "batch  the ERRANDS"));
    expect(dedupeKey("idea", "Batch the errands")).not.toBe(dedupeKey("noticed", "Batch the errands"));
  });
});

describe("archive, later, act and reopen", () => {
  function ready() {
    const b = brief("2026-06-17", [...CARDS]);
    insightsFromBrief(owner, b, parseDoc(b));
    return listInsights(me(), { now: NOW }).insights.find((i) => i.kind === "idea")!;
  }

  it("Later puts it off until tomorrow's brief", () => {
    const i = ready();
    const r = decideInsight(me(), i.id, { action: "later" }, "t", NOW);
    expect([r.insight.status, r.insight.snoozeUntil]).toEqual(["later", "2026-06-18"]);
    expect(listInsights(me(), { now: NOW }).insights.map((x) => x.id)).not.toContain(i.id);
    // Just after midnight Central it is back.
    expect(listInsights(me(), { now: new Date("2026-06-18T05:05:00Z") }).insights.map((x) => x.id)).toContain(i.id);
  });

  it("Act turns the picked steps into tasks in Ready under Miscellaneous, and Reopen takes them back", () => {
    const i = ready();
    const r = decideInsight(me(), i.id, { action: "act", steps: [2, 0, 2] }, "t", NOW);
    expect(r.created.map((c) => c.title)).toEqual(["Make one list", "Ask Sam to come"]);
    expect(r.insight.status).toBe("acted");
    const items = listItems(owner);
    const made = items.filter((x) => r.created.some((c) => c.id === x.id));
    expect(made.map((x) => x.status)).toEqual(["ready", "ready"]);
    const misc = items.find((x) => x.id === made[0]!.parentId)!;
    expect(misc.title).toBe("Miscellaneous");
    expect(() => decideInsight(me(), i.id, { action: "act", steps: [1] }, "t", NOW)).toThrow(/already/);

    const back = decideInsight(me(), i.id, { action: "reopen" }, "t", NOW);
    expect(back.insight.status).toBe("open");
    expect(back.insight.acted).toEqual([]);
    const after = listItems(owner).filter((x) => r.created.some((c) => c.id === x.id));
    expect(after).toEqual([]);
  });

  it("Act needs a step that exists", () => {
    const i = ready();
    expect(() => decideInsight(me(), i.id, { action: "act", steps: [7] }, "t", NOW)).toThrow(/Pick at least one step/);
  });
});

describe("routes", () => {
  it("lists, acts and refuses other people's insights", async () => {
    const b = brief(new Date().toISOString().slice(0, 10), [...CARDS]);
    insightsFromBrief(owner, b, parseDoc(b));
    const list = await call(listRoute, "GET", "/api/insights", owner);
    expect(list.status).toBe(200);
    const all = list.body.insights as { id: string; kind: string }[];
    expect(all.length).toBe(3);
    const idea = all.find((i) => i.kind === "idea")!;

    expect((await call(listRoute, "GET", "/api/insights?status=nope", owner)).status).toBe(400);
    expect((await call(listRoute, "GET", "/api/insights", null)).status).toBe(401);
    expect((await call(listRoute, "GET", "/api/insights", partner)).status).toBe(403);

    const bad = await call(actionRoute, "POST", `/api/insights/${idea.id}`, owner, { action: "act" }, { id: idea.id });
    expect(bad.status).toBe(400);
    const ok = await call(actionRoute, "POST", `/api/insights/${idea.id}`, owner, { action: "act", steps: [0, 1] }, { id: idea.id });
    expect(ok.status).toBe(200);
    expect((ok.body.created as unknown[]).length).toBe(2);
    expect((await call(actionRoute, "POST", "/api/insights/ins_missing", owner, { action: "archive" }, { id: "ins_missing" })).status).toBe(404);

    const week = await call(weekRoute, "GET", "/api/insights/week", owner);
    expect(week.status).toBe(200);
    expect((week.body.insights as { acted: number }).acted).toBe(1);
  });
});

describe("the week", () => {
  it("counts done against added by local week, finished by day and open by area", () => {
    const db = getDb();
    const add = (v: Partial<typeof schema.workItems.$inferInsert>) => {
      const id = `wk_${Math.random().toString(36).slice(2)}`;
      db.insert(schema.workItems)
        .values({ id, userId: owner, kind: "project", status: "captured", title: "t", ...v } as typeof schema.workItems.$inferInsert)
        .run();
      return id;
    };
    const area = add({ kind: "area", title: "Home", createdAt: "2026-05-01T12:00:00Z" });
    // Monday June 15 is the week's start; 04:30Z on Monday is still Sunday in Chicago.
    add({ parentId: area, status: "settled", completedAt: "2026-06-15T15:00:00Z", createdAt: "2026-06-15T14:00:00Z" });
    add({ parentId: area, status: "settled", completedAt: "2026-06-17T15:00:00Z", createdAt: "2026-06-10T14:00:00Z" });
    add({ parentId: area, status: "settled", completedAt: "2026-06-15T04:30:00Z", createdAt: "2026-06-10T14:00:00Z" });
    add({ parentId: area, status: "ready", createdAt: "2026-06-16T14:00:00Z" });
    const w = insightWeek(me(), NOW);
    expect([w.start, w.today, w.numbers.days]).toEqual(["2026-06-15", "2026-06-17", 3]);
    expect([w.numbers.done, w.numbers.added]).toEqual([2, 2]);
    expect(w.byDay.map((d) => d.done)).toEqual([1, 0, 1, null, null, null, null]);
    expect(w.flow.map((f) => [f.start, f.done, f.added])).toEqual([
      ["2026-05-25", 0, 0],
      ["2026-06-01", 0, 0],
      ["2026-06-08", 1, 2],
      ["2026-06-15", 2, 2],
    ]);
    expect(w.openByArea).toEqual([{ id: area, title: "Home", color: null, open: 1 }]);
  });

  it("weeks start on Monday", () => {
    expect(weekStart("2026-06-21")).toBe("2026-06-15");
    expect(weekStart("2026-06-15")).toBe("2026-06-15");
  });
});
