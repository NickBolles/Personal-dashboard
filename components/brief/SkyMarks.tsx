"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useMemo, useState, type CSSProperties, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChipButton, Hotspot } from "@/components/ui";
import { api } from "@/lib/client/api";
import { completionT, countsLine, newIds, placeMarks, SKY_KIND_LABEL, SKY_KINDS, type SkyMark, type SkyPoint, type SkyRect, type SkyView } from "@/lib/sky";
import { arcY } from "./sky";

export const SKY_KEY = ["brief", "sky"] as const;

/** Today's marks. Local data only, so it polls; any brief action refetches it too (it sits under the brief's key). */
export function useSkyMarks(enabled = true) {
  return useQuery({
    queryKey: SKY_KEY,
    queryFn: () => api.get<SkyView>("/api/home/sky"),
    enabled,
    staleTime: 20_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
}

/** Where the text sits in the top of the sky, in percent of the stage: marks keep clear of it. */
/** Half a hit area plus a little: how far a mark's centre stays from anything else that takes a tap. */
const CLEAR = 14;

const AVOID: SkyRect[] = [
  // date and greeting
  { x0: 0, y0: 0, x1: 58, y1: 40 },
  // rebuild, improve and settings buttons
  { x0: 70, y0: 0, x1: 100, y1: 34 },
];

const KIND_WORD: Record<SkyMark["kind"], string> = { star: "Done", decision: "Decision", insight: "Insight", aurora: "Commitment kept" };

const time = (iso: string, timeZone: string) =>
  Number.isFinite(Date.parse(iso))
    ? new Date(iso).toLocaleString("en-US", {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
        timeZoneName: "short",
        timeZone,
      })
    : "Time unknown";

function read(key: string): string[] | null {
  try {
    const raw = window.localStorage.getItem(key);
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : null;
  } catch {
    return null;
  }
}
function write(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode, full storage: popping again is harmless */
  }
}

/** The arc's band in stage percent, so marks never sit on the day's line or its calendar dots. */
function useArcBand(stage: RefObject<HTMLElement | null>) {
  const [band, setBand] = useState<{ top: number; bottom: number; w: number; h: number; avoid: SkyRect[] } | null>(null);
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const arc = el.querySelector<HTMLElement>(".brief-arc");
      const h = el.offsetHeight;
      if (!arc || !h) return;
      const top = (arc.offsetTop / h) * 100;
      const bottom = ((arc.offsetTop + arc.offsetHeight) / h) * 100;
      const w = el.offsetWidth;
      if (!w) return;
      // Header text grows/wraps at text zoom; fixed percentage masks are not reliable obstacles.
      // Measure the text's own line boxes, not its flex-1 container: the container spans the whole
      // row on phones, which would wall off every star's band on a short stage.
      const origin = el.getBoundingClientRect();
      const rects: DOMRect[] = [];
      for (const child of Array.from(el.querySelectorAll<HTMLElement>(".brief-sky-top > *"))) {
        if (child.matches("button, a, [role=button]")) {
          rects.push(child.getBoundingClientRect());
          continue;
        }
        const walker = document.createTreeWalker(child, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        if (typeof range.getClientRects !== "function") {
          rects.push(child.getBoundingClientRect());
          continue;
        }
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          if (!n.textContent?.trim()) continue;
          range.selectNodeContents(n);
          for (const r of Array.from(range.getClientRects())) if (r.width > 0 && r.height > 0) rects.push(r);
        }
      }
      const avoid = rects.map((r) => ({
        x0: ((r.left - origin.left) / w) * 100,
        y0: ((r.top - origin.top) / h) * 100,
        x1: ((r.right - origin.left) / w) * 100,
        y1: ((r.bottom - origin.top) / h) * 100,
      }));
      setBand((b) =>
        b &&
        Math.abs(b.top - top) < 0.5 &&
        Math.abs(b.bottom - bottom) < 0.5 &&
        Math.abs(b.w - w) < 1 &&
        Math.abs(b.h - h) < 1 &&
        JSON.stringify(b.avoid) === JSON.stringify(avoid)
          ? b
          : { top, bottom, w, h, avoid },
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // The greeting's text changes after hydration without resizing the stage.
    const header = el.querySelector(".brief-sky-top");
    const mo = typeof MutationObserver === "undefined" || !header ? null : new MutationObserver(measure);
    if (header) mo?.observe(header, { subtree: true, childList: true, characterData: true });
    return () => {
      ro.disconnect();
      mo?.disconnect();
    };
  }, [stage]);
  return band;
}

function Details({ mark, timezone }: { mark: SkyMark; timezone: string }) {
  const open = mark.kind === "insight" ? "See it in Insights" : mark.kind === "aurora" ? "See your commitments" : "Open the task";
  return (
    <div className="sky-pop">
      <p className="sky-pop-kind">
        <span>{KIND_WORD[mark.kind]}</span>
        {mark.kind === "aurora" ? null : <span>{time(mark.at, timezone)}</span>}
      </p>
      <p className="sky-pop-t">{mark.title}</p>
      <p className="sky-pop-d">{mark.detail}</p>
      {mark.kind === "star" ? (
        <p className="sky-pop-d">
          {mark.timeBasis === "observed"
            ? "First observed done, not exact completion"
            : mark.timeBasis === "completed"
              ? "Recorded completion time"
              : "Completion time unknown"}
        </p>
      ) : null}
      {mark.area ? (
        <p className="sky-pop-area" style={mark.area.color ? ({ "--mark": `var(--${mark.area.color})` } as CSSProperties) : undefined}>
          {mark.area.title}
        </p>
      ) : null}
      <Link className="sky-pop-a" href={mark.href}>
        {open}
      </Link>
    </div>
  );
}

const labelOf = (m: SkyMark) => `${KIND_WORD[m.kind]}: ${m.title}`;

/**
 * The marks layer over the top of the sky: a star per task finished, a dot in
 * the area's colour per question answered, a glow per insight waiting. Each is a
 * button whose details open on hover, tap or Tab. Stars follow completion time,
 * with perpendicular scatter seeded by id so
 * nothing jumps; only marks this device hasn't shown yet pop in. When every
 * pick is done the stars join into a constellation and one star shoots.
 */
export function SkyMarks({ sky, stage, picksDone }: { sky: SkyView; stage: RefObject<HTMLElement | null>; picksDone: boolean }) {
  const band = useArcBand(stage);
  const ids = useMemo(() => sky.marks.map((m) => m.id), [sky.marks]);
  const positions = useMemo(() => {
    // Stars use the whole household day (not the calendar's clipped 6AM–10PM stretch).
    // No horizontal jitter: even close completions retain their true chronology on every resize.
    const anchors = new Map<string, SkyPoint | null>();
    for (const m of sky.marks) {
      if (m.kind !== "star") continue;
      const t = completionT(m, sky.date, sky.timezone);
      const arc = band ?? { top: 46, bottom: 90 };
      anchors.set(m.id, t === null ? null : { x: 4 + 92 * t, y: arc.top + arcY(t) * (arc.bottom - arc.top) });
    }
    if (!band) {
      // Before the stage is measured (and where it can't be): the arc's usual band, spacing in percent.
      const arc = { top: 46, bottom: 90 };
      const blocked = (p: SkyPoint) => {
        if (p.y < arc.top - 4 || p.y > arc.bottom + 4) return false;
        const curve = arc.top + arcY(Math.min(1, Math.max(0, p.x / 100))) * (arc.bottom - arc.top);
        return Math.abs(p.y - curve) < (arc.bottom - arc.top) * 0.22;
      };
      return placeMarks(sky.marks, { avoid: AVOID, blocked, anchors });
    }
    // Measured: every hit area (24px) keeps clear of the others, of the text and buttons, and of the arc's calendar dots and sun.
    const { w, h } = band;
    const mx = (CLEAR / w) * 100;
    const my = (CLEAR / h) * 100;
    const avoid = band.avoid.map((r) => ({ x0: r.x0 - mx, y0: r.y0 - my, x1: r.x1 + mx, y1: r.y1 + my }));
    const blocked = (p: SkyPoint) => {
      if (p.y < band.top - my * 2 || p.y > band.bottom + my * 2) return false;
      const curve = band.top + arcY(Math.min(1, Math.max(0, p.x / 100))) * (band.bottom - band.top);
      return (Math.abs(p.y - curve) * h) / 100 < CLEAR * 2;
    };
    return placeMarks(sky.marks, { avoid, blocked, anchors, size: { w, h }, minPx: CLEAR * 2 });
  }, [sky.marks, sky.date, sky.timezone, band]);

  // Pop only what this device hadn't shown today when the page opened (and anything that arrives after).
  const seenKey = `jarvis.sky.seen.${sky.date}`;
  const [seenAtOpen] = useState(() => read(seenKey));
  const fresh = useMemo(() => newIds(ids, seenAtOpen), [ids, seenAtOpen]);
  useEffect(() => write(seenKey, ids), [ids, seenKey]);

  // One shooting star the first time today's picks are all done on this device.
  const shotKey = `jarvis.sky.shot.${sky.date}`;
  const [shotBefore] = useState(() => !!read(shotKey)?.length);
  const [shotDone, setShotDone] = useState(false);
  const shoot = picksDone && !shotBefore && !shotDone;
  useEffect(() => {
    if (picksDone) write(shotKey, ["1"]);
  }, [picksDone, shotKey]);

  // A crowded sky leaves out what has no room of its own; the counts and the key still include it.
  const shown = sky.marks.filter((m) => positions.has(m.id));
  const stars = shown
    .filter((m) => m.kind === "star")
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id))
    .map((m) => positions.get(m.id)!);
  return (
    <div className="sky-marks" role="group" aria-label="Today so far" data-busy={sky.marks.length > 12 || undefined}>
      {picksDone && stars.length > 1 ? (
        <svg className="sky-constellation" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <polyline points={stars.map((p) => `${p.x},${p.y}`).join(" ")} />
        </svg>
      ) : null}
      {shown.some((m) => m.kind === "aurora") ? <i className="sky-aurora" aria-hidden="true" /> : null}
      {shoot ? <i className="sky-shoot" aria-hidden="true" onAnimationEnd={() => setShotDone(true)} /> : null}
      {shown.map((m) => {
        const p = positions.get(m.id)!;
        return (
          <Hotspot
            key={m.id}
            className="sky-mark"
            data-kind={m.kind}
            data-new={fresh.has(m.id) || undefined}
            style={
              { left: `${p.x}%`, top: `${p.y}%`, ...(m.area?.color && m.kind === "decision" ? { "--mark": `var(--${m.area.color})` } : {}) } as CSSProperties
            }
            label={labelOf(m)}
            details={<Details mark={m} timezone={sky.timezone} />}
          >
            <i />
          </Hotspot>
        );
      })}
      {shown.length < sky.marks.length ? (
        <span className="sr-only">{sky.marks.length - shown.length} marks not drawn: crowded or completion time unknown. Counts include them.</span>
      ) : null}
    </div>
  );
}

/** The counts under the headline; they open the key to the sky. */
export function SkyKey({ sky }: { sky: SkyView }) {
  const [open, setOpen] = useState(false);
  const line = countsLine(sky.counts);
  return (
    <div className="sky-key">
      <ChipButton active={open} aria-expanded={open} aria-controls="sky-key" onClick={() => setOpen((o) => !o)}>
        {line || "Nothing yet today"}
        <span className="sr-only">: what the marks mean</span>
      </ChipButton>
      {open ? (
        <div className="sky-key-panel" id="sky-key">
          <ul>
            {SKY_KINDS.map((k) => (
              <li key={k} data-kind={k}>
                <i aria-hidden="true" />
                {SKY_KIND_LABEL[k].key}
              </li>
            ))}
            <li data-kind="event">
              <i aria-hidden="true" />
              Today’s calendar on the arc, with the sun at now
            </li>
          </ul>
          <p>Hover or tap a mark to see what it is.</p>
          <p>Stars run left to right from midnight to midnight in {sky.timezone}, with a little vertical scatter. The calendar arc runs 6 AM to 10 PM.</p>
          <p>
            Skylight times are first observed done, not exact completion. Counts include crowded marks not drawn. Tasks without a known completion day are not
            included.
          </p>
        </div>
      ) : null}
    </div>
  );
}
