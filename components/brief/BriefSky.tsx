"use client";

import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Button, ButtonLink, Hotspot, KSpinner } from "@/components/ui";
import { GearIcon, RetryIcon, WandIcon } from "@/components/icons";
import { localMinutes } from "@/lib/time";
import type { BriefScheduleEvent, BriefView as View } from "@/lib/brief";
import { weatherLine, type Outside } from "@/lib/outside";
import { allPicks, arcT, arcY, clusterArc, DAY_END, DAY_START, greetingOf, nextEvent, nowLine, sunsetLine, useSky } from "./sky";
import { SkyKey, SkyMarks, useSkyMarks } from "./SkyMarks";
import type { BriefActions } from "./useBrief";

const builtAt = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const clock = (at: string | number, timeZone: string) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZone });
const at = (t: number): CSSProperties => ({ left: `${(t * 100).toFixed(2)}%`, top: `${(arcY(t) * 100).toFixed(2)}%` });

/**
 * The day as an arc from 6 AM to 10 PM: where the day stands, and where today's
 * calendar sits on it. Each calendar dot and the sun open their details on
 * hover, tap or Tab; the same facts are in the "right now" line.
 */
function useSize(ref: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      setSize((s) => (s && Math.abs(s.w - w) < 1 && Math.abs(s.h - h) < 1 ? s : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

const SUN = "sun";

function Arc({
  minutes,
  now,
  events,
  timezone,
  live,
  outside,
}: {
  minutes: number;
  now: number;
  events: BriefScheduleEvent[];
  timezone: string;
  live: string[];
  outside?: Outside;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const size = useSize(ref);
  const t = arcT(minutes);
  const up = minutes >= DAY_START && minutes <= DAY_END;
  const next = nextEvent(events, now)?.id;
  const timed = events
    .filter((e) => !e.allDay)
    .map((e) => ({ e, m: localMinutes(new Date(e.startsAt), timezone) }))
    .filter(({ m }) => m >= DAY_START && m <= DAY_END)
    .map(({ e, m }) => ({
      e,
      t: arcT(m),
      when: `${clock(e.startsAt, timezone)}${e.endsAt ? ` to ${clock(e.endsAt, timezone)}` : ""}`,
      state: e.past ? "Earlier today" : e.id === next ? "Next" : "Later today",
    }));
  const byId = new Map(timed.map((x) => [x.e.id, x]));
  // Dots too close to tap apart (and the sun) share one hotspot whose details list them all.
  const groups = clusterArc([...timed.map((x) => ({ key: x.e.id, t: x.t })), { key: SUN, t }], size);
  const dot = (x: (typeof timed)[number]) => <i className="brief-arc-ev" data-past={x.e.past || undefined} data-next={x.e.id === next || undefined} />;
  const eventPop = (x: (typeof timed)[number]) => (
    <div className="sky-pop" key={x.e.id}>
      <p className="sky-pop-kind">
        <span>{x.state}</span>
        <span>{x.when}</span>
      </p>
      <p className="sky-pop-t">{x.e.title}</p>
      {x.e.calendar ? <p className="sky-pop-d">{x.e.calendar}</p> : null}
    </div>
  );
  const weather = outside?.weather ? weatherLine(outside.weather) : null;
  const sunset = sunsetLine(outside, now, timezone);
  // The weather leads the "right now" line too: in the sun's card it is the title, not repeated under it.
  const rest = weather ? live.filter((l) => l !== weather) : live;
  const nowPop = (
    <div className="sky-pop" key={SUN}>
      <p className="sky-pop-kind">
        <span>Now</span>
        <span>{clock(now, timezone)}</span>
      </p>
      {weather ? <p className="sky-pop-t">{weather}</p> : null}
      {sunset ? <p className="sky-pop-d">{sunset}</p> : null}
      {rest.length ? (
        rest.map((l) => (
          <p key={l} className="sky-pop-d">
            {l}
          </p>
        ))
      ) : (
        <p className="sky-pop-d">Nothing else on the calendar today</p>
      )}
    </div>
  );
  return (
    <div className="brief-arc" data-up={up || undefined} ref={ref}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <path className="brief-arc-track" d="M0 100 Q50 -90 100 100" />
      </svg>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" style={{ clipPath: `inset(-20% ${(100 - t * 100).toFixed(2)}% -20% -5%)` }}>
        <path className="brief-arc-done" d="M0 100 Q50 -90 100 100" />
      </svg>
      {groups.map((keys) => {
        const sun = keys.includes(SUN);
        const evs = keys.filter((k) => k !== SUN).map((k) => byId.get(k)!);
        const anchor = evs[0];
        // The other dots in a group are drawn where they belong, without a hit area of their own.
        const rest = (sun ? evs : evs.slice(1)).map((x) => (
          <i
            key={`dot-${x.e.id}`}
            className="brief-arc-ev"
            aria-hidden="true"
            style={at(x.t)}
            data-past={x.e.past || undefined}
            data-next={x.e.id === next || undefined}
          />
        ));
        const more = sun ? evs.length : evs.length - 1;
        const label = sun
          ? `Now, ${clock(now, timezone)}${weather ? `, ${weather}` : ""}${sunset ? `, ${sunset.toLowerCase()}` : ""}${evs.length ? `, and ${evs.length === 1 ? "1 event" : `${evs.length} events`} around now` : ""}`
          : `${anchor!.when}: ${anchor!.e.title}${more ? `, and ${more} more` : ""}`;
        return [
          ...rest,
          <Hotspot
            key={sun ? SUN : anchor!.e.id}
            className={sun ? "brief-arc-h brief-arc-sun-h" : "brief-arc-h"}
            style={at(sun ? t : anchor!.t)}
            label={label}
            details={
              <div className="sky-pops">
                {sun ? nowPop : null}
                {evs.map(eventPop)}
              </div>
            }
          >
            {sun ? <i className="brief-arc-sun" /> : dot(anchor!)}
          </Hotspot>,
        ];
      })}
    </div>
  );
}

/** The headline arrives a word at a time, once per brief. */
function Words({ text }: { text: string }) {
  const words = text.split(/\s+/).filter(Boolean);
  return (
    <>
      {words.map((w, i) => (
        <span key={i}>
          <span className="brief-w" style={{ "--i": i } as CSSProperties}>
            {w}
          </span>
          {i < words.length - 1 ? " " : null}
        </span>
      ))}
    </>
  );
}

/**
 * The top of the brief: a sky that follows the time of day, the day's arc, the
 * headline and what is true right now. Nothing here waits on a model.
 */
export function BriefSky({ view, actions, canBuild, onImprove }: { view: View; actions: BriefActions; canBuild: boolean; onImprove?: () => void }) {
  const { brief, build, ai } = view;
  const { now, minutes, phase } = useSky(view.timezone);
  const stage = useRef<HTMLDivElement>(null);
  const sky = useSkyMarks();
  const picks = allPicks(brief);
  const picksDone = picks.length > 0 && picks.every((p) => p.state !== "open");
  const busy = build.state === "queued" || build.state === "building";
  const live = now === null ? [] : nowLine(view, now);
  const today =
    now === null ? "Today" : new Date(now).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", timeZone: view.timezone });
  return (
    <section className="brief-sky" data-phase={phase} data-source={brief.source} aria-labelledby="brief-headline">
      <div className="brief-sky-bg" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <div className="brief-sky-stage" ref={stage}>
        {sky.data && sky.data.date === view.date ? <SkyMarks sky={sky.data} stage={stage} picksDone={picksDone} /> : null}
        <header className="brief-sky-top">
          <div className="min-w-0 flex-1">
            <p className="eyebrow" data-dynamic>
              {today}
            </p>
            <h1 className="brief-hello" data-dynamic>
              {minutes === null ? "Your brief" : greetingOf(minutes)}
            </h1>
          </div>
          {canBuild ? (
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon={<RetryIcon className="h-4 w-4" />}
              loading={actions.build.isPending}
              disabled={busy || build.buildsLeft <= 0}
              title={build.buildsLeft <= 0 ? "Rebuilt as often as allowed today" : undefined}
              onClick={() => actions.build.mutate({})}
            >
              Rewrite the brief with what’s true now
            </Button>
          ) : null}
          {onImprove ? (
            <Button variant="ghost" size="sm" iconOnly icon={<WandIcon className="h-4 w-4" />} onClick={onImprove}>
              Improve the brief
            </Button>
          ) : null}
          <ButtonLink href="/settings/brief" variant="ghost" size="sm" iconOnly icon={<GearIcon className="h-4 w-4" />}>
            Brief settings
          </ButtonLink>
        </header>

        {minutes !== null && now !== null ? (
          <Arc minutes={minutes} now={now} events={view.day?.events ?? []} timezone={view.timezone} live={live} outside={view.outside} />
        ) : (
          <div className="brief-arc" aria-hidden="true" />
        )}
      </div>

      <p className="brief-byline" data-source={brief.source}>
        {brief.source === "ai" ? (
          <>
            <span>Written by Atlas</span>
            <span data-dynamic>at {builtAt(brief.builtAt)}</span>
          </>
        ) : (
          <span>Built from your Home priorities</span>
        )}
      </p>
      <h2 className="brief-headline" id="brief-headline" key={brief.id ?? "rules"}>
        <Words text={brief.headline} />
      </h2>
      {brief.lead ? <p className="brief-lead">{brief.lead}</p> : null}
      {sky.data && sky.data.date === view.date ? <SkyKey sky={sky.data} /> : null}

      {live.length ? (
        <ul className="brief-now" aria-label="Right now" data-dynamic>
          {live.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      ) : null}

      {busy ? (
        <p className="brief-status" role="status">
          <KSpinner /> {brief.source === "ai" ? "Rewriting your brief…" : "Atlas is writing your brief…"}
        </p>
      ) : build.state === "failed" ? (
        <p className="brief-status" data-tone="bad" role="status">
          <span>Couldn’t write the brief: {build.message}</span>
          {ai.on && ai.available && build.buildsLeft > 0 ? (
            <Button size="sm" variant="ghost" loading={actions.build.isPending} onClick={() => actions.build.mutate({})}>
              Try again
            </Button>
          ) : null}
        </p>
      ) : build.state === "blocked" ? (
        <p className="brief-status" data-tone="wn" role="status">
          <span>{build.message}</span>
          <Button size="sm" variant="ghost" loading={actions.build.isPending} onClick={() => actions.build.mutate({ budgetOverride: true })}>
            Build anyway
          </Button>
        </p>
      ) : null}
    </section>
  );
}
