import { describe, expect, it } from "vitest";
import { completionT, placeMarks, STAR_SCATTER_PX, type SkyPoint } from "@/lib/sky";
import { arcY } from "@/components/brief/sky";

const date = "2026-06-15";
const timezone = "America/Chicago";
const mark = (at: string) => ({ at, timeBasis: "completed" as const });

describe("completion-time anchors", () => {
  it("uses the full household day without clamping midnight or night onto daytime", () => {
    expect(completionT(mark("2026-06-15T05:00:00Z"), date, timezone)).toBe(0);
    expect(completionT(mark("2026-06-15T17:00:00Z"), date, timezone)).toBe(0.5);
    expect(completionT(mark("2026-06-16T04:59:00Z"), date, timezone)).toBeCloseTo(1439 / 1440);
    expect(completionT(mark("2026-06-16T05:00:00Z"), date, timezone)).toBeNull();
    expect(completionT(mark("2026-06-15T04:59:00Z"), date, timezone)).toBeNull();
    expect(completionT(mark("2026-06-15T17:00:00Z"), date, "Asia/Tokyo")).toBeNull();
  });

  it("preserves real chronology through both DST changes and repeated clock times", () => {
    const spring = "2026-03-08";
    expect(completionT(mark("2026-03-08T08:00:00Z"), spring, timezone)).toBeCloseTo(2 / 23);
    const fall = "2026-11-01";
    const first = completionT(mark("2026-11-01T06:30:00Z"), fall, timezone)!;
    const second = completionT(mark("2026-11-01T07:30:00Z"), fall, timezone)!;
    expect(first).toBeCloseTo(1.5 / 25);
    expect(second).toBeCloseTo(2.5 / 25);
    expect(first).toBeLessThan(second);
  });

  it("does not invent unknown, missing, invalid or other-day times", () => {
    for (const at of ["", "bad", "2026-06-14T17:00:00Z", "2026-06-16", "2026-06-15T17:00:00"]) expect(completionT(mark(at), date, timezone)).toBeNull();
    expect(completionT({ at: "2026-06-15T17:00:00Z" }, date, timezone)).toBeNull();
    expect(completionT({ ...mark("2026-06-15T17:00:00Z"), timeBasis: "observed" }, date, timezone)).toBe(0.5);
    expect(placeMarks([], { anchors: new Map() }).size).toBe(0);
  });

  const marks = Array.from({ length: 24 }, (_, i) => ({ id: `star:${i}`, ...mark(new Date(Date.parse("2026-06-15T05:00:00Z") + i * 3600000).toISOString()) }));
  const anchors = new Map<string, SkyPoint | null>(
    marks.map((m) => {
      const t = completionT(m, date, timezone)!;
      return [m.id, { x: 4 + 92 * t, y: 46 + 44 * arcY(t) }];
    }),
  );

  it("never displaces time horizontally, bounds vertical scatter, and is stable on reload/resize", () => {
    for (const w of [320, 368, 412, 706, 1000, 1440]) {
      const size = { w, h: 220 };
      const opts = { anchors, size };
      const placed = placeMarks(marks, opts);
      expect(placed.size).toBeGreaterThan(5);
      expect(placed).toEqual(placeMarks([...marks].reverse(), opts));
      let previous = -Infinity;
      for (const [id, p] of placed) {
        expect(Math.abs(p.x - anchors.get(id)!.x)).toBeLessThanOrEqual(0.0051);
        expect((Math.abs(p.y - anchors.get(id)!.y) * size.h) / 100).toBeLessThanOrEqual(STAR_SCATTER_PX + 0.02);
        expect(p.x).toBeGreaterThanOrEqual(previous);
        previous = p.x;
      }
      for (const [id, p] of placeMarks(marks.slice(0, 12), opts)) expect(placed.get(id)).toEqual(p);
    }
  });

  it("hides dense same-time marks rather than pushing their completion times", () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ id: `dense:${i}`, ...mark("2026-06-15T17:00:00Z") }));
    const denseAnchors = new Map(many.map((m) => [m.id, { x: 50, y: 50 }]));
    const size = { w: 320, h: 220 };
    const placed = placeMarks(many, { anchors: denseAnchors, size });
    expect(placed.size).toBeGreaterThan(0);
    expect(placed.size).toBeLessThan(10);
    const points = [...placed.values()];
    for (const [i, p] of points.entries()) {
      expect(p.x).toBe(50);
      for (const q of points.slice(i + 1)) expect((Math.abs(p.y - q.y) * size.h) / 100).toBeGreaterThanOrEqual(27.98);
    }
    expect(placeMarks(many, { anchors: denseAnchors, size, blocked: () => true }).size).toBe(0);
    expect(placeMarks([many[0]], { anchors: new Map([[many[0].id, null]]), size }).size).toBe(0);
  });

  it("keeps a star whose preferred band is walled off by the page, in its own time column", () => {
    // Late evening on a phone: header buttons sit above the natural curve and the stage edge below it.
    const size = { w: 412, h: 150 };
    const m = { id: "star:late", ...mark("2026-06-16T02:20:00Z") };
    const anchor = { x: 89, y: 80 };
    const avoid = [{ x0: 78, y0: 25, x1: 100, y1: 66 }];
    const placed = placeMarks([m], { anchors: new Map([[m.id, anchor]]), size, avoid });
    const p = placed.get(m.id)!;
    expect(p).toBeDefined();
    expect(p.x).toBe(89);
    expect(p.y).toBeGreaterThanOrEqual(8);
    expect(p.y).toBeLessThan(25);
    expect(placed).toEqual(placeMarks([m], { anchors: new Map([[m.id, anchor]]), size, avoid }));
    // With no clear spot anywhere in its column it is still left out, never moved in time.
    expect(placeMarks([m], { anchors: new Map([[m.id, anchor]]), size, avoid: [{ x0: 0, y0: 0, x1: 100, y1: 100 }] }).size).toBe(0);
  });
});
