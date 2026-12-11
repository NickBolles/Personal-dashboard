import type { TagColor } from "@/lib/item-tags";
import { addDays, localDate, startOfLocalDay } from "@/lib/time";

/**
 * Home's sky: one mark per thing that happened today (GET /api/home/sky). The
 * server says what each mark is (title, detail, area, when, where it links), so
 * the page never has to work out what a mark means. Placement is the page's job
 * and is a pure function of the data and geometry, never render-time randomness.
 */

/**
 * star: a task finished today. decision: a question answered today. insight: something the brief noticed,
 * still waiting. aurora: a weekly commitment that reached its target today.
 */
export type SkyMarkKind = "star" | "decision" | "insight" | "aurora";

export type SkyMark = {
  kind: SkyMarkKind;
  /** Stable across refetches: a star for work item `wk_1` is always `star:work:wk_1`. */
  id: string;
  title: string;
  /** One short line: where it came from, or what was chosen. */
  detail: string;
  area?: { title: string; color: TagColor | null };
  /** When it happened (ISO); for insights, when the brief was written. */
  at: string;
  /** Skylight is first observed done; an absent basis on a star is unknown, not exact completion. */
  timeBasis?: "completed" | "observed";
  href: string;
};

export type SkyView = {
  /** The local day the marks are for (YYYY-MM-DD, household time zone). */
  date: string;
  timezone: string;
  generatedAt: string;
  marks: SkyMark[];
  counts: Record<SkyMarkKind, number>;
};

export const SKY_KIND_LABEL: Record<SkyMarkKind, { one: string; many: string; key: string }> = {
  star: { one: "done", many: "done", key: "A task you finished today" },
  decision: { one: "decision", many: "decisions", key: "A question you answered today, in its area’s colour" },
  insight: { one: "insight", many: "insights", key: "Something the brief noticed, waiting in Insights" },
  aurora: { one: "commitment kept", many: "commitments kept", key: "A weekly commitment that reached its target today" },
};

export const SKY_KINDS: SkyMarkKind[] = ["star", "decision", "insight", "aurora"];

export function countMarks(marks: SkyMark[]): Record<SkyMarkKind, number> {
  const out: Record<SkyMarkKind, number> = { star: 0, decision: 0, insight: 0, aurora: 0 };
  for (const m of marks) out[m.kind]++;
  return out;
}

/** "3 done · 1 decision · 2 insights"; kinds with none are left out. */
export function countsLine(counts: Record<SkyMarkKind, number>): string {
  return SKY_KINDS.filter((k) => counts[k] > 0)
    .map((k) => `${counts[k]} ${counts[k] === 1 ? SKY_KIND_LABEL[k].one : SKY_KIND_LABEL[k].many}`)
    .join(" · ");
}

// --- Placement -----------------------------------------------------------

/** A rectangle in percent of the sky layer (0–100 on both axes). */
export type SkyRect = { x0: number; y0: number; x1: number; y1: number };
export type SkyPoint = { x: number; y: number };

/** A date alone or a timezone-less clock cannot honestly place a completion instant. */
export function isSkyInstant(at: string | null | undefined): at is string {
  return !!at && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(at) && Number.isFinite(Date.parse(at));
}

/** Full household day, midnight to midnight. Elapsed time preserves order even in a repeated DST hour. */
export function completionT(mark: Pick<SkyMark, "at" | "timeBasis">, date: string, timezone: string): number | null {
  if (!mark.timeBasis || !isSkyInstant(mark.at)) return null;
  const at = Date.parse(mark.at);
  if (localDate(at, timezone) !== date) return null;
  const start = startOfLocalDay(date, timezone).getTime();
  const end = startOfLocalDay(addDays(date, 1), timezone).getTime();
  return (at - start) / (end - start);
}

/** Maximum perpendicular displacement from the calendar curve; horizontal displacement is always zero. */
export const STAR_SCATTER_PX = 56;

/** 32-bit FNV-1a: the same id always seeds the same sequence. */
export function hashId(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: a small seeded random in [0, 1). */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const inside = (p: SkyPoint, r: SkyRect) => p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;

/**
 * Where each mark sits, in percent of the layer. Stars use a supplied time anchor
 * with bounded vertical scatter; other marks draw whole-stage candidates. Each
 * sequence is seeded by its own id and keeps the first candidate clear of the text
 * (`avoid`, `blocked`) and of the marks placed before it. Marks are placed oldest first, so
 * a new mark later in the day never moves one already showing. Pure: the same
 * ids and areas give the same positions on every render and every device.
 */
export function placeMarks(
  marks: Pick<SkyMark, "id" | "at">[],
  opts: {
    bounds?: SkyRect;
    avoid?: SkyRect[];
    blocked?: (p: SkyPoint) => boolean;
    gap?: number;
    tries?: number;
    /** The layer's size in px. With it, marks keep `minPx` apart on screen and one with no room is left out. */
    size?: { w: number; h: number };
    minPx?: number;
    /** Time anchors for stars. Null means no honest position on this day's arc. */
    anchors?: Map<string, SkyPoint | null>;
  } = {},
): Map<string, SkyPoint> {
  const bounds = opts.bounds ?? { x0: 4, y0: 8, x1: 96, y1: 92 };
  const avoid = opts.avoid ?? [];
  const size = opts.size && opts.size.w > 0 && opts.size.h > 0 ? opts.size : null;
  const tries = opts.tries ?? (size ? 120 : 40);
  const minPx = opts.minPx ?? 28;
  const ordered = [...marks].sort((a, b) => {
    // Time-anchored stars get first use of their bounded space, then decorative marks.
    const priority = Number(opts.anchors?.has(b.id) ?? false) - Number(opts.anchors?.has(a.id) ?? false);
    return priority || Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id);
  });
  // A fixed gap: a busier sky must not shift the marks already showing.
  const gap = opts.gap ?? 7;
  const out = new Map<string, SkyPoint>();
  const placed: SkyPoint[] = [];
  for (const m of ordered) {
    if (out.has(m.id)) continue;
    const anchored = opts.anchors?.has(m.id);
    const anchor = opts.anchors?.get(m.id);
    if (anchored && !anchor) continue;
    const rand = seeded(hashId(m.id));
    let best: SkyPoint | null = null;
    let bestRoom = -1;
    let roomy = false;
    // Whether any candidate cleared the text, buttons and arc (as opposed to only other marks being in the way).
    let clearSeen = false;
    const clear = (p: SkyPoint) =>
      p.x >= bounds.x0 && p.x <= bounds.x1 && p.y >= bounds.y0 && p.y <= bounds.y1 && !avoid.some((r) => inside(p, r)) && !opts.blocked?.(p);
    // Distance on screen when the size is known (two hit areas never overlap), else in a squashed space: the layer is wider than it is tall.
    const roomAt = (p: SkyPoint) =>
      placed.reduce(
        (d, q) => Math.min(d, size ? Math.hypot(((p.x - q.x) * size.w) / 100, ((p.y - q.y) * size.h) / 100) : Math.hypot((p.x - q.x) * 0.6, p.y - q.y)),
        Infinity,
      );
    for (let i = 0; i < tries; i++) {
      const p = anchor
        ? { x: anchor.x, y: anchor.y + (rand() < 0.5 ? -1 : 1) * (28 + rand() * (STAR_SCATTER_PX - 28)) * (size ? 100 / size.h : 0.5) }
        : { x: bounds.x0 + rand() * (bounds.x1 - bounds.x0), y: bounds.y0 + rand() * (bounds.y1 - bounds.y0) };
      if (!clear(p)) continue;
      clearSeen = true;
      const room = roomAt(p);
      if (room >= (size ? minPx : gap)) {
        best = p;
        roomy = true;
        break;
      }
      if (room > bestRoom) {
        bestRoom = room;
        best = p;
      }
    }
    // The preferred band can be walled off by the page itself (late evening on a phone: the header
    // buttons above, the stage edge below), which would hide the star just finished. Then walk the
    // same time column outward and take the nearest clear, roomy spot — still never moving it in time.
    // Crowding by other marks keeps the old rule: no room of its own, left out.
    if (anchor && size && !roomy && !clearSeen) {
      const sign = hashId(m.id) % 2 ? 1 : -1;
      for (let d = 28; d <= size.h && !roomy; d += 4) {
        for (const s of [sign, -sign]) {
          const p = { x: anchor.x, y: anchor.y + (s * d * 100) / size.h };
          if (clear(p) && roomAt(p) >= minPx) {
            best = p;
            roomy = true;
            break;
          }
        }
      }
    }
    // On a crowded screen a mark with no room of its own is left out (the counts still include it).
    if ((size || anchored) && !roomy) continue;
    const p = best ?? { x: bounds.x1, y: bounds.y1 };
    const round = { x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 };
    out.set(m.id, round);
    placed.push(round);
  }
  return out;
}

/** Ids showing now that were not showing last time: only these pop. */
export function newIds(current: string[], seen: Iterable<string> | null): Set<string> {
  if (!seen) return new Set(current);
  const before = new Set(seen);
  return new Set(current.filter((id) => !before.has(id)));
}
