import { describe, expect, it } from "vitest";
import type { CalendarEvent, NextAction } from "@/lib/contracts";
import type { WorkItem } from "@/lib/work";
import { comingUp, dedupeSpans, focusDay, focusWeek, readyQueue, type FocusWindow, type Span } from "./insights-ahead";

// A UTC day keeps the arithmetic readable: 8:00 to 18:00, mornings until 10:00.
const H = 3_600_000;
const day0 = Date.UTC(2026, 10, 30); // Monday
const at = (d: number, h: number) => day0 + d * 86_400_000 + h * H;
const win = (d: number, future = false): FocusWindow => ({
  date: ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"][d]!,
  label: ["Mon", "Tue", "Wed", "Thu", "Fri"][d]!,
  from: at(d, 8),
  to: at(d, 18),
  morning: at(d, 10),
  future,
});
const span = (d: number, from: number, to: number, title = "Meeting", calendar: string | null = null): Span => ({
  start: at(d, from),
  end: at(d, to),
  title,
  calendar,
});

describe("focusDay", () => {
  it("counts free stretches of 90 minutes or more between 8 and 6", () => {
    // 8-9 free (60, too short), 9-10 busy, 10-12:30 free (150), 12:30-13 busy, 13-18 free (300)
    const r = focusDay([span(0, 9, 10), span(0, 12.5, 13)], win(0));
    expect(r.minutes).toBe(450);
    expect(r.morningClear).toBe(false);
  });

  it("a clear day is the whole window, and its morning is clear", () => {
    expect(focusDay([], win(0))).toEqual({ minutes: 600, morningClear: true });
  });

  it("focus blocks protect time instead of breaking it; events outside the window don't count", () => {
    const r = focusDay([span(0, 8, 11, "Deep work"), span(0, 6, 7.5), span(0, 18, 20), span(0, 11, 12)], win(0));
    // busy 11-12 only: 8-11 (180) and 12-18 (360)
    expect(r).toEqual({ minutes: 540, morningClear: true });
  });

  it("overlapping meetings merge", () => {
    const r = focusDay([span(0, 10, 12), span(0, 11, 13), span(0, 13, 14.5)], win(0));
    // 8-10 (120), 14:30-18 (210)
    expect(r.minutes).toBe(330);
  });
});

describe("dedupeSpans", () => {
  it("keeps one of the same event read twice, the longer one", () => {
    const out = dedupeSpans([span(0, 9, 9.5, "Standup"), span(0, 9, 10, "standup "), span(0, 9, 10, "Other")]);
    expect(out).toHaveLength(2);
    expect(out.find((s) => s.title !== "Other")!.end).toBe(at(0, 10));
  });
});

describe("focusWeek", () => {
  it("adds the days so far, leaves days to come empty, and counts focus blocks by area", () => {
    const days = [win(0), win(1), win(2, true), win(3, true), win(4, true)];
    const f = focusWeek(days, [span(0, 9, 10), span(1, 8, 10, "Focus: brief", "Work"), span(1, 13, 14), span(2, 8, 12, "Focus", "Work")], (s) =>
      s.calendar === "Work" ? "Momentum" : null,
    );
    expect(f.byDay.map((d) => d.hours)).toEqual([8, 9, null, null, null]);
    expect(f.hours).toBe(17);
    expect(f.mornings).toEqual({ clear: 1, of: 2 });
    // Wednesday is still to come: only Tuesday's two hours count.
    expect(f.blocks).toEqual([{ area: "Momentum", hours: 2 }]);
  });

  it("leaves out a day the calendar doesn't reach instead of reading it as free", () => {
    const f = focusWeek([{ ...win(0), known: false }, win(1), win(2, true)], [span(1, 9, 10)], () => null);
    expect(f.byDay.map((d) => d.hours)).toEqual([null, 8, null]);
    expect(f.mornings).toEqual({ clear: 0, of: 1 });
    expect(f.uncounted).toBe(1);
  });

  it("names a focus block with no life area Other", () => {
    const f = focusWeek([win(0)], [span(0, 8, 9.5, "Heads down")], () => null);
    expect(f.blocks).toEqual([{ area: "Other", hours: 1.5 }]);
  });
});

const item = (id: string, extra: Partial<WorkItem> = {}): WorkItem =>
  ({
    id,
    parentId: null,
    kind: "task",
    title: `T ${id}`,
    status: "ready",
    sortOrder: 0,
    targetDate: null,
    archived: false,
    createdAt: "2026-11-01T00:00:00Z",
    ...extra,
  }) as WorkItem;

describe("readyQueue", () => {
  it("keeps Ready tasks, nearest target date first, then the queue's order", () => {
    const q = readyQueue(
      [
        item("a", { sortOrder: 2 }),
        item("b", { sortOrder: 1 }),
        item("c", { targetDate: "2026-12-05" }),
        item("d", { status: "in_progress" }),
        item("e", { archived: true }),
        item("f", { kind: "area" }),
      ],
      (i) => (i.id === "c" ? "Home" : null),
    );
    expect(q.items.map((i) => i.id)).toEqual(["c", "b", "a"]);
    expect(q.items[0]).toMatchObject({ area: "Home", href: "/areas?item=c", targetDate: "2026-12-05" });
    expect(q.total).toBe(3);
  });

  it("shows the first few and counts them all", () => {
    const q = readyQueue(
      Array.from({ length: 7 }, (_, i) => item(`x${i}`, { sortOrder: i })),
      () => null,
      5,
    );
    expect(q.items).toHaveLength(5);
    expect(q.total).toBe(7);
  });
});

const action = (id: string, dueAt: string | undefined, extra: Partial<NextAction> = {}): NextAction =>
  ({ id, source: "todos", sourceId: id, title: `A ${id}`, status: "open", href: `/todos#${id}`, dueAt, sourceLabel: "To-dos", ...extra }) as NextAction;
const event = (id: string, startsAt: string, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id,
  title: `E ${id}`,
  startsAt,
  source: "skylight",
  ...extra,
});

describe("comingUp", () => {
  const now = new Date("2026-12-04T15:00:00Z");
  it("merges dated items and timed events from now on, soonest first, within a week", () => {
    const out = comingUp(
      [
        action("late", "2026-12-04T14:00:00Z"),
        action("soon", "2026-12-04T18:00:00Z"),
        action("today", "2026-12-05T05:59:59Z", { dueIsDate: true }),
        action("undated", undefined),
        action("done", "2026-12-05T00:00:00Z", { status: "completed" }),
        action("far", "2026-12-20T00:00:00Z"),
      ],
      [event("past", "2026-12-04T10:00:00Z"), event("next", "2026-12-04T16:00:00Z"), event("allday", "2026-12-05T00:00:00Z", { allDay: true })],
      now,
    );
    expect(out.map((c) => c.id)).toEqual(["event:next", "soon", "today"]);
    expect(out[0]).toMatchObject({ kind: "event", allDay: false });
    expect(out[2]).toMatchObject({ kind: "task", allDay: true, source: "To-dos" });
  });

  it("stops at the limit and lists an action once", () => {
    const a = action("a", "2026-12-04T16:00:00Z");
    const out = comingUp([a, a, action("b", "2026-12-04T17:00:00Z"), action("c", "2026-12-04T18:00:00Z")], [], now, 2);
    expect(out.map((c) => c.id)).toEqual(["a", "b"]);
  });
});
