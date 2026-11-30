"use client";

import Link from "next/link";
import { useState, type CSSProperties, type FormEvent } from "react";
import { Button, ButtonLink, Checkbox, EmptyState, ErrorNote, Field, Input, Kpi, ProgressBar, Segmented, Select, Skeleton } from "@/components/ui";
import { COUNTED_BY, COUNTED_BY_LABEL, type BalancePeriod, type BalanceView, type CommitmentView, type CountedBy } from "@/lib/values";
import { useBalance, useCommitments, useValueActions, useValues } from "./useValues";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** "3 h 20 min", "45 min". */
export function hours(minutes: number) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
}

/**
 * Life balance (docs/values.md): each life area's share of your time against the weight you give it, the
 * alignment score and the biggest gap. Time comes from the calendar and workouts; rules in Settings → Values.
 */
export function LifeBalance() {
  const [period, setPeriod] = useState<BalancePeriod>("week");
  const values = useValues();
  const q = useBalance(period);
  const none = values.data && values.data.values.length === 0;
  return (
    <section aria-labelledby="ins-balance-h" className="ins-sec" data-testid="ins-balance">
      <div className="ins-h-row">
        <h2 className="ins-h" id="ins-balance-h">
          Life balance
        </h2>
        {none ? null : (
          <Segmented
            label="Period"
            value={period}
            onChange={setPeriod}
            options={[
              { value: "week", label: "This week" },
              { value: "4w", label: "4 weeks" },
            ]}
          />
        )}
      </div>
      {none ? (
        <EmptyState title="Say what you value" action={<ButtonLink href="/settings/values">Set your values</ButtonLink>}>
          Give each part of your life a weight, and this shows where your time went against it.
        </EmptyState>
      ) : q.error && !q.data ? (
        <ErrorNote error={q.error} retry={() => q.refetch()} />
      ) : q.data ? (
        <BalanceBody b={q.data} />
      ) : (
        <Skeleton h={120} />
      )}
    </section>
  );
}

function BalanceBody({ b }: { b: BalanceView }) {
  if (!b.sortedMinutes)
    return (
      <p className="ins-muted">
        Nothing on the calendar or in workouts counted yet {b.period === "week" ? "this week" : "these four weeks"}.{" "}
        {b.unsortedMinutes ? (
          <>
            {hours(b.unsortedMinutes)} matched no rule. <Link href="/settings/values">Sort it in your values</Link>
          </>
        ) : null}
      </p>
    );
  return (
    <div className="ins-balance">
      {b.biggestGap ? (
        <div className="ins-gap" data-tone={b.biggestGap.gap < 0 ? "under" : "over"}>
          <p className="ins-gap-k">Biggest gap</p>
          <p className="ins-gap-t">{b.biggestGap.text}</p>
        </div>
      ) : null}
      <div className="ins-balance-kpis">
        <Kpi label="Alignment" value={b.alignment ?? "–"} delta="out of 100" tone={b.alignment != null && b.alignment >= 75 ? "ok" : "ai"} />
        <Kpi label="Time counted" value={hours(b.sortedMinutes)} />
      </div>
      <ul className="ins-shares" aria-label="Share of your time against what you value">
        {b.areas.map((a) => (
          <li key={a.lifeArea} className="ins-share">
            <span className="ins-bar-n">{a.lifeArea}</span>
            <span className="ins-share-track" aria-hidden style={{ "--v": `${a.share}%`, "--w": `${a.weight}%` } as CSSProperties}>
              <i />
              <b />
            </span>
            <span className="ins-bar-v">
              {a.share}%<span className="ins-bar-sub"> of {a.weight}%</span>
              <span className="sr-only"> of your time; you give it {a.weight}%</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="ins-legend" aria-hidden>
        <span data-k="share">Your time</span> <span data-k="weight">What you value</span>
      </p>
      {b.unsortedMinutes ? (
        <p className="ins-muted">
          {hours(b.unsortedMinutes)} matched no rule{b.unsortedCalendars[0] ? `, most of it on ${b.unsortedCalendars[0].calendar}` : ""}.{" "}
          <Link href="/settings/values">Sort it in your values</Link>
        </p>
      ) : null}
    </div>
  );
}

/** Weekly commitments: this week's count against the target, ticks for the ones kept by hand, and a way to add one. */
export function Commitments() {
  const q = useCommitments();
  const actions = useValueActions();
  const [error, setError] = useState<string | null>(null);
  const run = (p: Promise<unknown>) => {
    setError(null);
    p.catch((e: unknown) => setError(e instanceof Error ? e.message : "That didn't save. Try again."));
  };
  return (
    <section aria-labelledby="ins-commitments-h" className="ins-sec" data-testid="ins-commitments">
      <h2 className="ins-h" id="ins-commitments-h">
        Commitments
      </h2>
      {q.error && !q.data ? <ErrorNote error={q.error} retry={() => q.refetch()} /> : null}
      {q.data ? (
        <>
          {q.data.commitments.length ? (
            <ul className="ins-commits">
              {q.data.commitments.map((c) => (
                <Commitment key={c.id} c={c} start={q.data.start} today={q.data.today} run={run} actions={actions} />
              ))}
            </ul>
          ) : (
            <p className="ins-muted">A weekly target, like three workouts or one date night. Reach it and the sky on Home shows an aurora.</p>
          )}
          {error ? (
            <p className="ins-error" role="alert">
              {error}
            </p>
          ) : null}
          <AddCommitment onAdd={(body) => actions.addCommitment(body)} />
        </>
      ) : q.error ? null : (
        <Skeleton h={80} />
      )}
    </section>
  );
}

function Commitment({
  c,
  start,
  today,
  run,
  actions,
}: {
  c: CommitmentView;
  start: string;
  today: string;
  run: (p: Promise<unknown>) => void;
  actions: ReturnType<typeof useValueActions>;
}) {
  const kept = c.count >= c.targetPerWeek;
  const days = DAYS.map((label, i) => ({ label, date: addDays(start, i) })).filter((d) => d.date <= today);
  return (
    <li className="ins-commit" data-kept={kept || undefined}>
      <div className="ins-commit-top">
        <p className="ins-commit-t">{c.title}</p>
        <p className="ins-commit-n">
          {c.count} of {c.targetPerWeek}
          {kept ? " · kept" : ""}
        </p>
      </div>
      <ProgressBar
        value={Math.min(100, (c.count / c.targetPerWeek) * 100)}
        tone={kept ? "ok" : "ai"}
        label={`${c.title}: ${c.count} of ${c.targetPerWeek} this week`}
      />
      <p className="ins-commit-how">
        {COUNTED_BY_LABEL[c.countedBy]}
        {c.countedBy === "calendar" && c.match ? `: “${c.match}”` : ""}
        {c.lifeArea ? ` · ${c.lifeArea}` : ""}
      </p>
      {c.countedBy === "manual" ? (
        <fieldset className="ins-commit-days">
          <legend className="sr-only">Days this week you did {c.title}</legend>
          {days.map((d) => (
            <Checkbox key={d.date} label={d.label} checked={c.checked.includes(d.date)} onChange={(done) => run(actions.check(c.id, { day: d.date, done }))} />
          ))}
        </fieldset>
      ) : null}
      <div className="ins-commit-acts">
        {/* aria-label, not a hidden span: a hidden (absolutely placed) span reads as "Archive : …" */}
        <Button size="sm" variant="ghost" aria-label={`Archive: ${c.title}`} onClick={() => run(actions.changeCommitment(c.id, { archived: true }))}>
          Archive
        </Button>
      </div>
    </li>
  );
}

function AddCommitment({ onAdd }: { onAdd: (body: { title: string; targetPerWeek: number; countedBy: CountedBy; match?: string }) => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [target, setTarget] = useState("3");
  const [countedBy, setCountedBy] = useState<CountedBy>("manual");
  const [match, setMatch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!open)
    return (
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        Add a commitment
      </Button>
    );
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onAdd({ title, targetPerWeek: Number(target), countedBy, ...(countedBy === "calendar" ? { match } : {}) });
      setTitle("");
      setMatch("");
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't save. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="ins-commit-form" onSubmit={submit} aria-label="Add a commitment">
      <Field id="cmt-title" label="What">
        <Input id="cmt-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Date night" maxLength={120} required />
      </Field>
      <Field id="cmt-target" label="Times a week">
        <Input id="cmt-target" type="number" inputMode="numeric" min={1} max={21} value={target} onChange={(e) => setTarget(e.target.value)} required />
      </Field>
      <Field id="cmt-by" label="Counted by">
        <Select id="cmt-by" value={countedBy} onChange={(e) => setCountedBy(e.target.value as CountedBy)}>
          {COUNTED_BY.map((k) => (
            <option key={k} value={k}>
              {COUNTED_BY_LABEL[k]}
            </option>
          ))}
        </Select>
      </Field>
      {countedBy === "calendar" ? (
        <Field id="cmt-match" label="Words in the event's title">
          <Input id="cmt-match" value={match} onChange={(e) => setMatch(e.target.value)} placeholder="date night" maxLength={80} required />
        </Field>
      ) : null}
      {error ? (
        <p className="ins-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="ins-commit-acts">
        <Button type="submit" size="sm" variant="primary" loading={busy}>
          Add
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
