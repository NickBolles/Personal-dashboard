"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { Button, Checkbox, EmptyState, ErrorNote, Kpi, Page, Pill, Skeleton, Toast } from "@/components/ui";
import { formatDueWhen } from "@/components/actions/format";
import { SparkleIcon } from "@/components/icons";
import { INSIGHT_KIND_LABEL, type InsightView, type InsightWeek } from "@/lib/insights";
import type { InsightAhead } from "@/lib/insights-ahead";
import { useInsightActions, useInsightAhead, useInsightWeek, useInsights, type InsightActions } from "./useInsights";
import { Commitments, LifeBalance } from "./LifeBalance";
import "./insights.css";

/** How far a card has to travel before letting go archives it (left) or puts it off (right). */
export const SWIPE_PX = 90;

const day = (d: string, opts: Intl.DateTimeFormatOptions) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", ...opts });

/**
 * The Insights page (docs/insights.md): this week in four numbers, the insights waiting as a stack to
 * archive, put off or act on, life balance and commitments (docs/values.md), focus and what is up next, and the
 * week's tasks, workouts and check-ins underneath.
 */
export function InsightsView() {
  const list = useInsights();
  const week = useInsightWeek();
  const actions = useInsightActions();
  const { undo, setUndo, error, setError } = actions;

  useEffect(() => {
    if (!undo) return;
    const t = window.setTimeout(() => setUndo(null), 8000);
    return () => window.clearTimeout(t);
  }, [undo, setUndo]);

  const w = week.data;
  return (
    <Page width="medium" className="@container">
      <div className="ins" data-density="sleek">
        <header className="ins-hero">
          <p className="ins-eyebrow">Insights</p>
          <h1 className="ins-title">{w ? `Week of ${day(w.start, { month: "long", day: "numeric" })}` : "This week"}</h1>
          {w ? <p className="ins-lead">{headline(w)}</p> : null}
          {w ? <Numbers week={w} /> : week.error ? null : <Skeleton h={64} />}
          {week.error && !w ? <ErrorNote error={week.error} retry={() => week.refetch()} /> : null}
        </header>

        <section aria-labelledby="ins-for-you-h">
          <h2 className="ins-h" id="ins-for-you-h">
            For you
          </h2>
          {list.error && !list.data ? <ErrorNote error={list.error} retry={() => list.refetch()} /> : null}
          {list.data ? <InsightStack insights={list.data.insights} actions={actions} /> : list.error ? null : <Skeleton h={160} />}
        </section>

        <LifeBalance />
        <Commitments />
        <Ahead />

        {w ? <WeekCharts week={w} /> : null}

        <p className="ins-sources">
          From your tasks, calendar, workouts, nightly check-ins and the brief. Weeks start on Monday. <Link href="/brief">Back to the brief</Link>
        </p>

        {error || undo ? (
          <div className="ins-undo">
            {error ? (
              <Toast tone="bad" message={error} action={{ label: "Dismiss", onClick: () => setError(null) }} />
            ) : undo ? (
              <Toast tone="ok" message={undo.message} action={{ label: "Undo", onClick: () => void actions.reopen(undo.id) }} />
            ) : null}
          </div>
        ) : null}
      </div>
    </Page>
  );
}

function headline(w: InsightWeek): string {
  const { done, added } = w.numbers;
  if (!done && !added) return "A quiet week so far.";
  if (done >= added) return `You finished ${done} and added ${added}, so the list is getting shorter.`;
  return `You finished ${done} and added ${added}, so the list grew by ${added - done}.`;
}

function Numbers({ week }: { week: InsightWeek }) {
  const n = week.numbers;
  const i = week.insights;
  return (
    <div className="ins-stats">
      <Kpi label="Done" value={n.done} delta={`${n.added} added`} tone={n.done >= n.added && n.done > 0 ? "ok" : undefined} />
      <Kpi label="Workouts" value={week.workouts ? n.workouts : "–"} delta={week.workouts ? "this week" : "Workouts is off"} />
      <Kpi label="Check-ins" value={`${n.checkins}/${n.days}`} delta="nights this week" />
      <Kpi label="Insights" value={i.acted} delta={`acted on, of ${i.raised}`} tone={i.acted ? "ai" : undefined} />
    </div>
  );
}

/**
 * The insights waiting, one card at a time. Drag left (or press Archive, or the left arrow) to archive,
 * right (Later, or the right arrow) to see it again tomorrow. An idea's steps can be picked and added to
 * Ready as tasks.
 */
export function InsightStack({ insights, actions }: { insights: InsightView[]; actions: InsightActions }) {
  const top = insights[0];
  if (!top) {
    return (
      <EmptyState icon={<SparkleIcon className="h-5 w-5" />} title="All caught up">
        New ones come with tomorrow&apos;s brief.
      </EmptyState>
    );
  }
  return (
    <div className="ins-stack">
      {/* The next card peeks out from under the top one. */}
      {insights[1] ? <div className="ins-under" aria-hidden /> : null}
      <InsightCard key={top.id} insight={top} count={insights.length} actions={actions} />
    </div>
  );
}

function InsightCard({ insight, count, actions }: { insight: InsightView; count: number; actions: InsightActions }) {
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [picked, setPicked] = useState<number[]>([]);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);

  const archive = () => void actions.decide(insight, "archive");
  const later = () => void actions.decide(insight, "later");
  const act = () => void actions.decide(insight, "act", picked);

  const onDown = (e: PointerEvent<HTMLElement>) => {
    // Drag from the card itself, not from a button or a step's checkbox.
    if ((e.target as HTMLElement).closest("button, input, label, a")) return;
    start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDragging(true);
  };
  const onMove = (e: PointerEvent<HTMLElement>) => {
    if (!start.current || start.current.id !== e.pointerId) return;
    setDx(e.clientX - start.current.x);
  };
  const onUp = (e: PointerEvent<HTMLElement>) => {
    if (!start.current || start.current.id !== e.pointerId) return;
    const d = e.clientX - start.current.x;
    start.current = null;
    setDragging(false);
    if (d <= -SWIPE_PX) archive();
    else if (d >= SWIPE_PX) later();
    else setDx(0);
  };
  const onCancel = () => {
    start.current = null;
    setDragging(false);
    setDx(0);
  };
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      archive();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      later();
    }
  };

  const toward = dx <= -SWIPE_PX / 2 ? "archive" : dx >= SWIPE_PX / 2 ? "later" : undefined;
  const label = `${INSIGHT_KIND_LABEL[insight.kind]}: ${insight.title}`;
  return (
    <article
      className="ins-card"
      data-kind={insight.kind}
      data-toward={toward}
      data-dragging={dragging || undefined}
      style={dx ? ({ "--dx": `${dx}px` } as CSSProperties) : undefined}
      tabIndex={0}
      aria-label={label}
      aria-describedby="ins-card-keys"
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onCancel}
      onKeyDown={onKey}
    >
      <div className="ins-card-top">
        <span className="ins-kind">{INSIGHT_KIND_LABEL[insight.kind]}</span>
        <span className="ins-count">{count === 1 ? "1 waiting" : `1 of ${count}`}</span>
      </div>
      <h3 className="ins-card-t">{insight.title}</h3>
      {insight.body ? <p className="ins-card-b">{insight.body}</p> : null}
      {insight.steps.length ? (
        <fieldset className="ins-steps">
          <legend className="ins-steps-l">Pick steps to add to Ready</legend>
          {insight.steps.map((s, i) => (
            <Checkbox
              key={i}
              label={s}
              checked={picked.includes(i)}
              onChange={(on) => setPicked((p) => (on ? [...p, i].sort((a, b) => a - b) : p.filter((x) => x !== i)))}
            />
          ))}
        </fieldset>
      ) : null}
      <div className="ins-card-acts">
        <Button variant="ghost" size="sm" onClick={archive}>
          Archive
        </Button>
        <Button variant="ghost" size="sm" onClick={later}>
          Later
        </Button>
        {insight.steps.length ? (
          <Button variant="primary" size="sm" disabled={!picked.length} onClick={act}>
            {picked.length > 1 ? `Add ${picked.length} to Ready` : "Add to Ready"}
          </Button>
        ) : null}
      </div>
      <p id="ins-card-keys" className="sr-only">
        Left arrow archives it, right arrow brings it back tomorrow.
      </p>
      <span className="ins-hint ins-hint-l" aria-hidden>
        Archive
      </span>
      <span className="ins-hint ins-hint-r" aria-hidden>
        Later
      </span>
    </article>
  );
}

function Bars({ label, rows, unit }: { label: string; rows: { key: string; name: string; value: number | null; sub?: string }[]; unit: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value ?? 0));
  return (
    <ul className="ins-bars" aria-label={label}>
      {rows.map((r) => (
        <li key={r.key} className="ins-bar" data-empty={r.value == null || undefined}>
          <span className="ins-bar-n">{r.name}</span>
          <span className="ins-bar-track" aria-hidden>
            <i style={{ "--v": `${((r.value ?? 0) / max) * 100}%` } as CSSProperties} />
          </span>
          <span className="ins-bar-v">
            {r.value == null ? <span className="sr-only">not yet</span> : r.value}
            <span className="sr-only"> {unit}</span>
            {r.sub ? <span className="ins-bar-sub"> {r.sub}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

const hours = (h: number) => `${h}h`;

/** Focus (unbroken time on the calendar this week) and Up next (Ready tasks and what is coming with a time). */
function Ahead() {
  const q = useInsightAhead();
  if (q.error && !q.data)
    return (
      <section aria-labelledby="ins-focus-h" className="ins-sec">
        <h2 className="ins-h" id="ins-focus-h">
          Focus
        </h2>
        <ErrorNote error={q.error} retry={() => q.refetch()} />
      </section>
    );
  if (!q.data) return <Skeleton h={140} />;
  return (
    <>
      <Focus focus={q.data.focus} />
      <UpNext next={q.data.upNext} />
    </>
  );
}

function focusSummary(f: NonNullable<InsightAhead["focus"]>): string {
  if (!f.mornings.of) return "Nothing to measure yet this week: Atlas has no calendar for the days so far.";
  return [
    f.hours ? `${hours(f.hours)} in stretches of 90 minutes or more between 8 and 6.` : "No stretch of 90 minutes or more between 8 and 6 yet.",
    `Mornings clear before 10: ${f.mornings.clear} of ${f.mornings.of}.`,
    f.uncounted ? `${f.uncounted === 1 ? "One day" : `${f.uncounted} days`} before Atlas had your calendar ${f.uncounted === 1 ? "is" : "are"} left out.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function Focus({ focus }: { focus: InsightAhead["focus"] }) {
  return (
    <section aria-labelledby="ins-focus-h" className="ins-sec" data-testid="ins-focus">
      <div className="ins-h-row">
        <h2 className="ins-h" id="ins-focus-h">
          Focus
        </h2>
        <span className="ins-h-meta">Unbroken time, hours</span>
      </div>
      {focus ? (
        <>
          <Bars
            label="Unbroken hours each working day this week"
            unit="hours"
            rows={focus.byDay.map((d) => ({ key: d.date, name: d.label, value: d.hours }))}
          />
          <p className="ins-muted ins-after">{focusSummary(focus)}</p>
          {focus.blocks.length ? (
            <div className="ins-chips" role="group" aria-label="Time booked as focus, by life area">
              {focus.blocks.map((b) => (
                <Pill key={b.area}>
                  {b.area} {hours(b.hours)}
                </Pill>
              ))}
            </div>
          ) : null}
        </>
      ) : (
        <p className="ins-muted">Focus comes from your calendar, and Atlas doesn’t see one yet.</p>
      )}
    </section>
  );
}

function UpNext({ next }: { next: InsightAhead["upNext"] }) {
  const { ready, coming } = next;
  return (
    <section aria-labelledby="ins-next-h" className="ins-sec" data-testid="ins-next">
      <h2 className="ins-h" id="ins-next-h">
        Up next
      </h2>
      <div className="ins-next">
        {ready ? (
          <div>
            <h3 className="ins-sub">Ready to start{ready.total > ready.items.length ? <span className="ins-h-meta"> {ready.total} in all</span> : null}</h3>
            {ready.items.length ? (
              <ul className="ins-list">
                {ready.items.map((t) => (
                  <li key={t.id}>
                    <Link href={t.href}>{t.title}</Link>
                    <span className="ins-bar-sub">
                      {[t.area, t.targetDate ? formatDueWhen({ dueAt: `${t.targetDate}T12:00:00Z`, dueIsDate: true, dueTimezone: "UTC" }) : null]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ins-muted">Nothing is in Ready. Steps you add from a card above land here.</p>
            )}
          </div>
        ) : null}
        <div>
          <h3 className="ins-sub">Coming up</h3>
          {coming.length ? (
            <ul className="ins-list">
              {coming.map((c) => (
                <li key={c.id} data-kind={c.kind}>
                  {c.href ? (
                    <Link href={c.href} target={c.external ? "_blank" : undefined} rel={c.external ? "noreferrer" : undefined}>
                      {c.title}
                    </Link>
                  ) : (
                    <span>{c.title}</span>
                  )}
                  <span className="ins-bar-sub" data-dynamic>
                    {[formatDueWhen({ dueAt: c.at, dueIsDate: c.allDay }), c.source].filter(Boolean).join(" · ")}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="ins-muted">Nothing with a date or time in the next week.</p>
          )}
        </div>
      </div>
    </section>
  );
}

function WeekCharts({ week }: { week: InsightWeek }) {
  const flowMax = Math.max(1, ...week.flow.flatMap((f) => [f.done, f.added]));
  const pct = (v: number) => ({ "--v": `${(v / flowMax) * 100}%` }) as CSSProperties;
  return (
    <>
      <section aria-labelledby="ins-days-h" className="ins-sec">
        <h2 className="ins-h" id="ins-days-h">
          Finished by day
        </h2>
        <Bars label="Tasks finished each day this week" unit="finished" rows={week.byDay.map((d) => ({ key: d.date, name: d.label, value: d.done }))} />
      </section>

      <section aria-labelledby="ins-flow-h" className="ins-sec">
        <h2 className="ins-h" id="ins-flow-h">
          Done and added, last 4 weeks
        </h2>
        <ul className="ins-flow" aria-label="Tasks finished and added per week">
          {week.flow.map((f) => (
            <li key={f.start} className="ins-flow-row">
              <span className="ins-bar-n">{day(f.start, { month: "short", day: "numeric" })}</span>
              <span className="ins-flow-bars" aria-hidden>
                <i data-k="done" style={pct(f.done)} />
                <i data-k="added" style={pct(f.added)} />
              </span>
              <span className="ins-bar-v">
                {f.done} done, {f.added} added
              </span>
            </li>
          ))}
        </ul>
        <p className="ins-legend" aria-hidden>
          <span data-k="done">Done</span> <span data-k="added">Added</span>
        </p>
      </section>

      {week.openByArea.length ? (
        <section aria-labelledby="ins-areas-h" className="ins-sec">
          <h2 className="ins-h" id="ins-areas-h">
            Open by area
          </h2>
          <Bars label="Open tasks in each area" unit="open" rows={week.openByArea.map((a) => ({ key: a.id, name: a.title, value: a.open }))} />
        </section>
      ) : null}

      {week.workouts ? (
        <section aria-labelledby="ins-workouts-h" className="ins-sec">
          <h2 className="ins-h" id="ins-workouts-h">
            Workouts
          </h2>
          <Bars
            label="Workouts per week"
            unit="workouts"
            rows={week.workouts.map((w) => ({ key: w.start, name: day(w.start, { month: "short", day: "numeric" }), value: w.sessions }))}
          />
        </section>
      ) : null}

      <section aria-labelledby="ins-checkins-h" className="ins-sec">
        <h2 className="ins-h" id="ins-checkins-h">
          From your check-ins
        </h2>
        {week.checkins.length ? (
          <ul className="ins-checkins">
            {week.checkins.map((c) => (
              <li key={c.date}>
                <span className="ins-bar-n">{day(c.date, { weekday: "short" })}</span>
                <span>
                  {c.summary ?? (c.priorities.length ? c.priorities.join(", ") : "Checked in")}
                  {c.tomorrow ? <span className="ins-bar-sub"> Next: {c.tomorrow}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="ins-muted">No nightly check-ins yet this week.</p>
        )}
      </section>
    </>
  );
}
