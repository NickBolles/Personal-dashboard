"use client";

import { EmptyState, SectionHeader, StateWord, ThingRow, useNow } from "@/components/ui";
import { WORK_WORD, type WorkState } from "@/lib/work-words";
import { relativeTime } from "@/lib/time";
import { SESSION_GROUP_LABEL, SESSION_STATE_LABEL, groupSessions, runtimeLabel, type Session, type SessionGroupKey } from "@/lib/sessions";
import "./sessions.css";

/** A session's state as the shared row mark (lib/work-words.ts): what needs you is filled, running pulses. */
export function thingStateOf(s: Pick<Session, "state" | "outcome" | "stalled">): WorkState {
  if (s.outcome === "failed") return "failed";
  if (s.state === "needs_input" || s.state === "your_turn") return "needs";
  if (s.state === "running") return s.stalled ? "stalled" : "working";
  if (s.state === "paused") return "stalled";
  return "done";
}

export const sessionHref = (s: Pick<Session, "id">) => `/sessions/${encodeURIComponent(s.id)}`;

/**
 * The plan's word for the state, with what is known beside it (failed, silent, how long). A run gone silent reads
 * Stalled, the word its mark, its task row and the chat use, never "Running" beside a stalled mark.
 */
export function sessionStateWords(s: Session, now: number): string {
  const word = SESSION_STATE_LABEL[s.state];
  if (s.outcome === "failed") return `${word} · failed ${relativeTime(s.endedAt ?? s.updatedAt, now)}`;
  if (s.stalled) return `${WORK_WORD.stalled} · no report since ${relativeTime(s.updatedAt, now)}`;
  if (s.state === "running") return `${word} · started ${relativeTime(s.startedAt, now)}`;
  if (s.state === "ended") return `${word} ${relativeTime(s.endedAt ?? s.updatedAt, now)}`;
  return `${word} · ${relativeTime(s.updatedAt, now)}`;
}

/** One session: its title and task, then its state, then runtime · where and the step it is on. */
export function SessionRow({ session: s, onOpen }: { session: Session; onOpen?: () => void }) {
  const now = useNow(30_000);
  const state = thingStateOf(s);
  const where = [runtimeLabel(s), s.task && s.task.title !== s.title ? s.task.title : null, s.unfiled ? "Unfiled" : null].filter(Boolean).join(" · ");
  return (
    <ThingRow
      className="ses-row"
      data-testid="session-row"
      data-session={s.id}
      state={state}
      refId={s.ref ?? undefined}
      title={s.title}
      status={
        <span className="ses-status" data-dynamic>
          <StateWord state={state}>{sessionStateWords(s, now)}</StateWord>
        </span>
      }
      sub={
        <span className="ses-sub">
          <span className="ses-where">{where}</span>
          {s.step ? <span className="ses-step">{s.step}</span> : null}
        </span>
      }
      href={sessionHref(s)}
      hitProps={onOpen ? { onClick: onOpen } : undefined}
    />
  );
}

const ORDER: SessionGroupKey[] = ["needs", "running", "paused", "ended"];

/** Sessions grouped by what they need from you: Needs you, Running, Paused, Recently ended. */
export function SessionList({ sessions, onOpen, emptyHint }: { sessions: readonly Session[]; onOpen?: () => void; emptyHint?: string }) {
  const now = useNow(60_000);
  const groups = groupSessions(sessions, now);
  const shown = ORDER.filter((k) => groups[k].length);
  if (!shown.length)
    return (
      <EmptyState title="No sessions">
        {emptyHint ?? "When an agent works on something for you, on any runtime, it shows up here with what it needs from you first."}
      </EmptyState>
    );
  return (
    <div className="ses-list">
      {shown.map((key) => (
        <section key={key} aria-label={SESSION_GROUP_LABEL[key]} data-group={key}>
          <SectionHeader label={SESSION_GROUP_LABEL[key]} count={groups[key].length} />
          {groups[key].map((s) => (
            <SessionRow key={s.id} session={s} onOpen={onOpen} />
          ))}
        </section>
      ))}
    </div>
  );
}
