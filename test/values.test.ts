/**
 * Values, life balance and commitments (docs/values.md): the weights, where time went (calendar events cut at
 * local midnight and at now, workouts), shares that add up to 100, the alignment score and the biggest gap;
 * commitments counted by hand, by workouts and by calendar; the sky's aurora; and the Sunday write-up.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { CalendarEvent } from "@/lib/contracts";

const cal = vi.hoisted(() => ({ events: [] as CalendarEvent[] }));
vi.mock("@/server/smart/data", async (orig) => ({
  ...(await orig<typeof import("@/server/smart/data")>()),
  visibleEvents: () => cal.events,
}));

import { __setTestDatabase, getDb, schema } from "@/server/db";
import { claimInstance, createSession, userById } from "@/server/auth";
import { createPerson } from "@/server/people";
import { updatePreferences } from "@/server/settings";
import { saveWorkout } from "@/server/workouts";
import {
  areaFor,
  balance,
  checkCommitment,
  createCommitment,
  eventSlices,
  listCommitments,
  listValues,
  putValues,
  recordTime,
  shares,
  updateCommitment,
  WORKOUT_MINUTES,
} from "@/server/values/store";
import { composeWeekly, weeklyTick, weeklyTitle } from "@/server/values/weekly";
import { listInsights } from "@/server/insights/store";
import { skyFor } from "@/server/brief/sky";
import * as valuesRoute from "@/app/api/values/route";
import * as balanceRoute from "@/app/api/balance/route";
import * as commitmentsRoute from "@/app/api/commitments/route";
import * as commitmentRoute from "@/app/api/commitments/[id]/route";
import * as checkRoute from "@/app/api/commitments/[id]/check/route";
import type { ValueInput } from "@/lib/values";

let owner: string;
let partner: string;
const me = () => userById(owner)!;
const TZ = "America/Chicago";

// Wednesday June 17 2026, 5 PM in Chicago (CDT, UTC-5). The week started Monday June 15.
const NOW = new Date("2026-06-17T22:00:00Z");

const VALUES: ValueInput[] = [
  { lifeArea: "Family", statement: "Be there", weight: 40, calendars: ["Family"], keywords: ["dinner"] },
  { lifeArea: "Work", weight: 40, calendars: ["Work"], keywords: [] },
  { lifeArea: "Health", weight: 20, keywords: ["run"], countsWorkouts: true },
];

let n = 0;
const ev = (title: string, calendar: string | undefined, startsAt: string, endsAt: string, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: `ev${++n}`,
  title,
  startsAt,
  endsAt,
  source: "skylight",
  ...(calendar ? { calendar } : {}),
  ...extra,
});

function workout(date: string, status: "completed" | "cancelled" = "completed") {
  const id = `wo_${date}_${++n}`;
  saveWorkout(owner, {
    id,
    requestId: `req_${id}`,
    version: 0,
    session: {
      date,
      title: "Strength",
      notes: "",
      status,
      exercises: [{ name: "Squat", equipment: "bodyweight", unit: "lb", sets: [{ reps: 10, done: true }] }],
    },
  });
}

async function call(mod: Record<string, unknown>, method: string, path: string, userId: string | null, body?: unknown, params: object = {}) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-jarvis-csrf": "1" };
  if (userId) headers.cookie = `jarvis_session=${createSession(userId).token}`;
  const req = new NextRequest(new URL(path, "http://jarvis.test"), { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
  const fn = mod[method] as (r: NextRequest, c: { params: Promise<object> }) => Promise<Response>;
  const res = await fn(req, { params: Promise.resolve(params) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

beforeAll(() => {
  __setTestDatabase();
  owner = claimInstance({ setupCode: "TESTCODE", name: "Nick", passcode: "synthetic-pass" });
  updatePreferences({ timezone: TZ, onboarding: { completedAt: new Date().toISOString() } });
  partner = createPerson({ name: "Sam", username: "sam", role: "adult", passcode: "synthetic-pass" }, owner).id;
});

beforeEach(() => {
  const db = getDb();
  for (const t of [
    schema.timeAllocation,
    schema.commitmentChecks,
    schema.commitments,
    schema.lifeValues,
    schema.insights,
    schema.workoutSessions,
    schema.workoutRequests,
  ])
    db.delete(t).run();
  cal.events = [];
});

describe("values", () => {
  it("saves the list whole, keeps ids by life area, and needs the weights to add up to 100", () => {
    const first = putValues(me(), { values: VALUES }, "t").values;
    expect(first.map((v) => [v.lifeArea, v.weight, v.source])).toEqual([
      ["Family", 40, "atlas"],
      ["Work", 40, "atlas"],
      ["Health", 20, "atlas"],
    ]);
    const again = putValues(
      me(),
      {
        values: [
          { ...VALUES[2]!, weight: 50 },
          { ...VALUES[0]!, weight: 50 },
        ],
        source: "import",
      },
      "t",
    ).values;
    expect(again.map((v) => [v.lifeArea, v.weight, v.source])).toEqual([
      ["Health", 50, "import"],
      ["Family", 50, "import"],
    ]);
    expect(again.find((v) => v.lifeArea === "Family")!.id).toBe(first[0]!.id);
    expect(() => putValues(me(), { values: [{ ...VALUES[0]!, weight: 30 }] }, "t")).toThrow(/add up to 30, not 100/);
    expect(() => putValues(me(), { values: [VALUES[0]!, { ...VALUES[0]!, lifeArea: "family", weight: 60 }] }, "t")).toThrow(/listed twice/);
    expect(putValues(me(), { values: [] }, "t").values).toEqual([]);
  });

  it("sorts time by workout, then calendar, then title keyword", () => {
    const values = putValues(me(), { values: VALUES }, "t").values;
    expect(areaFor({ source: "workout", title: "Legs", calendar: null }, values)).toBe("Health");
    expect(areaFor({ source: "calendar", title: "Standup", calendar: "work" }, values)).toBe("Work");
    expect(areaFor({ source: "calendar", title: "Family dinner", calendar: "Work" }, values)).toBe("Work");
    expect(areaFor({ source: "calendar", title: "Morning RUN", calendar: "Personal" }, values)).toBe("Health");
    expect(areaFor({ source: "calendar", title: "Dentist", calendar: "Personal" }, values)).toBeNull();
  });
});

describe("where time went", () => {
  it("cuts an event at local midnight and at now, and leaves out all-day and very long events", () => {
    const late = ev("Late call", "Work", "2026-06-17T03:30:00Z", "2026-06-17T05:30:00Z"); // 10:30 PM to 12:30 AM CDT
    expect(eventSlices(late, TZ, NOW).map((s) => [s.day, s.minutes])).toEqual([
      ["2026-06-16", 90],
      ["2026-06-17", 30],
    ]);
    const running = ev("Focus", "Work", "2026-06-17T21:00:00Z", "2026-06-17T23:00:00Z");
    expect(eventSlices(running, TZ, NOW).map((s) => s.minutes)).toEqual([60]);
    expect(eventSlices(ev("Later", "Work", "2026-06-18T15:00:00Z", "2026-06-18T16:00:00Z"), TZ, NOW)).toEqual([]);
    expect(eventSlices(ev("Trip", "Family", "2026-06-15T05:00:00Z", "2026-06-16T05:00:00Z", { allDay: true }), TZ, NOW)).toEqual([]);
    expect(eventSlices(ev("Left on", "Work", "2026-06-16T05:00:00Z", "2026-06-16T23:00:00Z"), TZ, NOW)).toEqual([]);
  });

  it("whole percents add up to exactly 100", () => {
    expect(shares([1, 1, 1])).toEqual([34, 33, 33]);
    expect(shares([0, 0])).toEqual([0, 0]);
    expect(shares([200, 100, 60, 40]).reduce((a, b) => a + b, 0)).toBe(100);
  });

  it("gives each area's share of the week against its weight, the alignment and the biggest gap", () => {
    putValues(me(), { values: VALUES }, "t");
    cal.events = [
      ev("Standup", "Work", "2026-06-15T14:00:00Z", "2026-06-15T20:00:00Z"), // 360 Work
      ev("Planning", "Work", "2026-06-16T14:00:00Z", "2026-06-16T17:00:00Z"), // 180 Work
      ev("Family dinner", "Personal", "2026-06-16T23:00:00Z", "2026-06-17T00:30:00Z"), // 90 Family
      ev("Run", "Personal", "2026-06-17T11:00:00Z", "2026-06-17T11:45:00Z"), // 45 Health
      ev("Dentist", "Personal", "2026-06-17T15:00:00Z", "2026-06-17T16:00:00Z"), // 60 unsorted
      ev("Last week", "Work", "2026-06-12T14:00:00Z", "2026-06-12T15:00:00Z"), // before the week
    ];
    workout("2026-06-16"); // 45 Health
    workout("2026-06-17", "cancelled");
    const b = balance(me(), "week", NOW);
    expect([b.start, b.end]).toEqual(["2026-06-15", "2026-06-17"]);
    expect(b.areas.map((a) => [a.lifeArea, a.minutes, a.share, a.weight, a.gap])).toEqual([
      ["Family", 90, 13, 40, -27],
      ["Work", 540, 75, 40, 35],
      ["Health", 90, 12, 20, -8],
    ]);
    expect(b.areas.reduce((a, x) => a + x.share, 0)).toBe(100);
    expect([b.sortedMinutes, b.unsortedMinutes]).toEqual([720, 60]);
    expect(b.unsortedCalendars).toEqual([{ calendar: "Personal", minutes: 60 }]);
    expect(b.alignment).toBe(65);
    expect(b.biggestGap).toEqual({ lifeArea: "Work", gap: 35, text: "Work took 75% of your time this week, more than the 40% you give it." });
    expect(WORKOUT_MINUTES).toBe(45);

    // Four weeks takes in last Friday too.
    expect(balance(me(), "4w", NOW).areas.find((a) => a.lifeArea === "Work")!.minutes).toBe(600);
  });

  it("drops an event that left the calendar, but keeps what was recorded when nothing is cached", () => {
    putValues(me(), { values: VALUES }, "t");
    const a = ev("Standup", "Work", "2026-06-15T14:00:00Z", "2026-06-15T15:00:00Z");
    const b2 = ev("Review", "Work", "2026-06-16T14:00:00Z", "2026-06-16T15:00:00Z");
    const c = ev("Lunch", "Work", "2026-06-15T17:00:00Z", "2026-06-15T18:00:00Z");
    cal.events = [a, b2, c];
    recordTime(me(), NOW);
    cal.events = [b2, c];
    recordTime(me(), NOW);
    expect(
      getDb()
        .select()
        .from(schema.timeAllocation)
        .all()
        .map((r) => r.title)
        .sort(),
    ).toEqual(["Lunch", "Review"]);
    cal.events = [];
    recordTime(me(), NOW);
    expect(getDb().select().from(schema.timeAllocation).all()).toHaveLength(2);
  });

  it("has no alignment without values or sorted time", () => {
    const b = balance(me(), "week", NOW);
    expect([b.areas, b.alignment, b.biggestGap]).toEqual([[], null, null]);
  });
});

describe("commitments", () => {
  it("counts by hand, by workouts and by calendar, and knows the day each reached its target", () => {
    createCommitment(me(), { title: "Read", targetPerWeek: 2 }, "t", NOW);
    createCommitment(me(), { title: "Lift", targetPerWeek: 2, countedBy: "workouts", lifeArea: "Health" }, "t", NOW);
    createCommitment(me(), { title: "Date night", targetPerWeek: 1, countedBy: "calendar", match: "date night" }, "t", NOW);
    const [read] = listCommitments(me(), NOW).commitments;
    checkCommitment(me(), read!.id, { day: "2026-06-15", done: true }, NOW);
    checkCommitment(me(), read!.id, { day: "2026-06-17", done: true }, NOW);
    checkCommitment(me(), read!.id, { day: "2026-06-17", done: true }, NOW);
    workout("2026-06-16");
    workout("2026-06-14"); // last week
    cal.events = [ev("Date Night", "Family", "2026-06-16T00:00:00Z", "2026-06-16T02:00:00Z")];
    recordTime(me(), NOW);

    const list = listCommitments(me(), NOW);
    expect([list.start, list.today]).toEqual(["2026-06-15", "2026-06-17"]);
    expect(list.commitments.map((c) => [c.title, c.count, c.reachedOn, c.checked])).toEqual([
      ["Read", 2, "2026-06-17", ["2026-06-15", "2026-06-17"]],
      ["Lift", 1, null, []],
      ["Date night", 1, "2026-06-15", []],
    ]);

    expect(() => checkCommitment(me(), read!.id, { day: "2026-06-18", done: true }, NOW)).toThrow(/up to today/);
    expect(() => checkCommitment(me(), read!.id, { day: "2026-06-14", done: true }, NOW)).toThrow(/this week/);
    const lift = list.commitments[1]!;
    expect(() => checkCommitment(me(), lift.id, { day: "2026-06-17", done: true }, NOW)).toThrow(/counts itself/);
    expect(checkCommitment(me(), read!.id, { day: "2026-06-17", done: false }, NOW).commitments[0]!.count).toBe(1);

    expect(() => updateCommitment(me(), lift.id, { countedBy: "calendar" }, "t", NOW)).toThrow(/which words/);
    const after = updateCommitment(me(), lift.id, { archived: true }, "t", NOW);
    expect(after.commitments.map((c) => c.title)).toEqual(["Read", "Date night"]);
  });

  it("puts an aurora in today's sky for one that reached its target today", () => {
    createCommitment(me(), { title: "Read", targetPerWeek: 1, lifeArea: "Mind" }, "t", NOW);
    const [read] = listCommitments(me(), NOW).commitments;
    expect(skyFor(me(), { now: NOW }).marks.filter((m) => m.kind === "aurora")).toEqual([]);
    checkCommitment(me(), read!.id, { day: "2026-06-17", done: true }, NOW);
    const sky = skyFor(me(), { now: NOW });
    const aurora = sky.marks.filter((m) => m.kind === "aurora");
    expect(aurora.map((m) => [m.id, m.title, m.detail, m.area?.title, m.href])).toEqual([
      [`aurora:${read!.id}:2026-06-17`, "Read", "1 of 1 this week", "Mind", "/insights#ins-commitments-h"],
    ]);
    expect(sky.counts.aurora).toBe(1);
    // Reached on an earlier day of the week: no aurora today.
    expect(skyFor(me(), { now: new Date("2026-06-18T22:00:00Z") }).marks.some((m) => m.kind === "aurora")).toBe(false);
  });
});

describe("the Sunday write-up", () => {
  const SUNDAY_7PM = new Date("2026-06-22T00:05:00Z"); // Sunday June 21, 7:05 PM CDT
  const SUNDAY_6PM = new Date("2026-06-21T23:00:00Z");

  it("writes the week up once, from Sunday at 7 PM, with steps for what fell short", () => {
    putValues(me(), { values: VALUES }, "t");
    createCommitment(me(), { title: "Read", targetPerWeek: 3 }, "t", SUNDAY_6PM);
    cal.events = [ev("Standup", "Work", "2026-06-15T14:00:00Z", "2026-06-15T20:00:00Z")];
    workout("2026-06-16");

    expect(weeklyTick(SUNDAY_6PM)).toBe(0);
    expect(weeklyTick(new Date("2026-06-17T00:30:00Z"))).toBe(0); // a Tuesday evening
    expect(weeklyTick(SUNDAY_7PM)).toBe(1);
    expect(weeklyTick(new Date("2026-06-22T03:00:00Z"))).toBe(0);

    const [w] = listInsights(me(), { now: SUNDAY_7PM }).insights.filter((i) => i.kind === "week");
    expect(w!.title).toBe(weeklyTitle("2026-06-15"));
    expect(w!.title).toBe("The week of Jun 15");
    expect(w!.body).toContain("You worked out once.");
    expect(w!.body).toContain("You kept 0 of 1 commitment; Read reached 0 of 3.");
    expect(w!.body).toContain("Work took 89% of your time this week");
    expect(w!.steps).toEqual(["Make room for Read next week", "Block an hour for Family next week"]);
  });

  it("says so when every commitment was kept", () => {
    createCommitment(me(), { title: "Lift", targetPerWeek: 1, countedBy: "workouts" }, "t", SUNDAY_6PM);
    workout("2026-06-20");
    const w = composeWeekly(me(), SUNDAY_7PM);
    expect(w.body).toContain("You kept all 1 commitment.");
    expect(w.steps).toEqual([]);
  });
});

describe("routes", () => {
  it("reads and saves values, balance and commitments, and refuses people without the brief", async () => {
    const put = await call(valuesRoute, "PUT", "/api/values", owner, { values: VALUES });
    expect(put.status).toBe(200);
    expect((put.body.values as unknown[]).length).toBe(3);
    const bad = await call(valuesRoute, "PUT", "/api/values", owner, { values: [{ ...VALUES[0], weight: 10 }] });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain("not 100");
    expect((await call(valuesRoute, "GET", "/api/values", owner)).body.values).toHaveLength(3);
    expect(listValues(owner)).toHaveLength(3);

    expect((await call(balanceRoute, "GET", "/api/balance?period=4w", owner)).status).toBe(200);
    expect((await call(balanceRoute, "GET", "/api/balance?period=year", owner)).status).toBe(400);

    const made = await call(commitmentsRoute, "POST", "/api/commitments", owner, { title: "Walk", targetPerWeek: 3 });
    expect(made.status).toBe(200);
    const id = (made.body.commitments as { id: string }[])[0]!.id;
    const today = made.body.today as string;
    expect((await call(checkRoute, "POST", `/api/commitments/${id}/check`, owner, { day: today, done: true }, { id })).status).toBe(200);
    expect((await call(commitmentsRoute, "POST", "/api/commitments", owner, { title: "Cal", targetPerWeek: 1, countedBy: "calendar" })).status).toBe(400);
    expect((await call(commitmentRoute, "PATCH", `/api/commitments/${id}`, partner, { archived: true }, { id })).status).toBe(403);
    expect((await call(commitmentRoute, "PATCH", `/api/commitments/cmt_none`, owner, { archived: true }, { id: "cmt_none" })).status).toBe(404);
    expect((await call(commitmentRoute, "PATCH", `/api/commitments/${id}`, owner, { archived: true }, { id })).status).toBe(200);
    expect((await call(valuesRoute, "GET", "/api/values", null)).status).toBe(401);
    expect((await call(valuesRoute, "GET", "/api/values", partner)).status).toBe(403);
  });
});
