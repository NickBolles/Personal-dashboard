"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ButtonLink, EmptyState, Page, Row, SectionHeader, StateDot, StateWord, useNow } from "@/components/ui";
import { AreasIcon, ChatIcon, ExternalIcon } from "@/components/icons";
import { RunCard } from "@/components/coordinator/running/RunCard";
import { useCoordinatorRuns } from "@/components/coordinator/running/useCoordinatorRuns";
import { useCoordinatorDecisions } from "@/components/decisions/useAnswerDecision";
import { COORDINATOR_COMPOSE_EVENT, COORDINATOR_STOP_EVENT } from "@/components/navigation/commands";
import { api } from "@/lib/client/api";
import { ARTIFACT_KIND_LABEL, ARTIFACT_STATE_LABEL, type Artifact } from "@/lib/artifacts";
import type { ComposeScope } from "@/lib/coordinator/compose";
import type { CoordinatorRunRow } from "@/lib/coordinator/runs-view";
import { needsYou, runtimeLabel } from "@/lib/sessions";
import { relativeTime } from "@/lib/time";
import { sessionStateWords, thingStateOf } from "./SessionList";
import { useSession } from "./useSessions";
import "./sessions.css";

const compose = (scope: ComposeScope) => void window.dispatchEvent(new CustomEvent(COORDINATOR_COMPOSE_EVENT, { detail: scope }));
const stop = (run: CoordinatorRunRow) => void window.dispatchEvent(new CustomEvent(COORDINATOR_STOP_EVENT, { detail: run }));

/**
 * One session (objects plan, "Session view"): where it runs, its state, the task it is part of, then the run's own
 * card (what it needs, its pipeline, steps, sub-runs and events) with the actions runs already take: Steer or Reply,
 * Retry or Resume, Ask and Stop all go through Atlas's one composer and stop command. Then what it made.
 */
export function SessionView({ id }: { id: string }) {
  const now = useNow(30_000);
  const q = useSession(id);
  const s = q.data?.session;
  const runs = useCoordinatorRuns(true, s?.source === "run");
  const decisions = useCoordinatorDecisions();
  const made = useQuery({
    queryKey: ["artifacts", "session", id],
    queryFn: ({ signal }) => api.get<{ artifacts: Artifact[] }>("/api/artifacts", signal),
    enabled: !!s,
    select: (r) => r.artifacts.filter((a) => a.session?.id === id),
  });
  const [stopping, setStopping] = useState<string | null>(null);
  if (q.isLoading) return <Page width="narrow">Loading session…</Page>;
  if (!s)
    return (
      <Page width="narrow">
        <EmptyState
          title="No session here"
          action={
            <ButtonLink size="sm" variant="secondary" href="/sessions">
              All sessions
            </ButtonLink>
          }
        >
          It may have been filed under a task that is archived, or the link is wrong.
        </EmptyState>
      </Page>
    );
  const run = s.ref ? runs.data?.runs.find((r) => r.ref === s.ref) : undefined;
  const state = thingStateOf(s);
  // A session that is part of a task is followed up where the task is: in the task's own chat, which opens with the
  // run named in the composer. The answer comes back in that chat, not here.
  const followVerb = !s.task || s.state === "ended" ? null : s.outcome === "failed" ? "Retry" : needsYou(s) ? "Reply" : "Follow up";
  const followHref = s.task ? `/areas?item=${encodeURIComponent(s.task.id)}&tab=chat&compose=1${s.ref ? `&about=${encodeURIComponent(s.ref)}` : ""}` : null;
  return (
    <Page width="narrow">
      <header className="ses-head" data-testid="session-head">
        <StateDot state={state} />
        <div className="ses-head-main">
          <span className="ses-eyebrow">
            <span>{runtimeLabel(s)}</span>
            {s.ref ? <span>{s.ref}</span> : null}
            {s.unfiled ? <span>Unfiled</span> : null}
          </span>
          <h1 className="ses-title">{s.title}</h1>
          <span data-dynamic>
            <StateWord state={state}>{sessionStateWords(s, now)}</StateWord>
          </span>
          <p className="ses-prov">
            {s.task ? (
              <>
                Part of <Link href={`/areas?item=${encodeURIComponent(s.task.id)}`}>{s.task.title}</Link>
              </>
            ) : s.area ? (
              <>
                Started in <Link href={`/areas?item=${encodeURIComponent(s.area.id)}`}>{s.area.title}</Link>
              </>
            ) : (
              "Not filed under a task yet"
            )}
            {s.parentRef ? <> · delegated by {s.parentRef}</> : null}
            {" · "}started {relativeTime(s.startedAt, now)}
          </p>
        </div>
      </header>
      {s.step && !run ? <p className="ses-prov">{s.step}</p> : null}
      <div className="ses-acts">
        {followVerb && followHref ? (
          <ButtonLink
            size="sm"
            variant="primary"
            href={followHref}
            icon={<ChatIcon className="h-3.5 w-3.5" />}
            aria-label={`${followVerb} in the chat of ${s.task!.title}`}
            data-testid="session-follow-up"
          >
            {followVerb}
          </ButtonLink>
        ) : null}
        {s.links.chat ? (
          <ButtonLink size="sm" variant="ghost" href={s.links.chat} icon={<ChatIcon className="h-3.5 w-3.5" />}>
            Open its chat
          </ButtonLink>
        ) : null}
        {s.links.task ? (
          <ButtonLink size="sm" variant="ghost" href={s.links.task} icon={<AreasIcon className="h-3.5 w-3.5" />}>
            {s.task ? "Open task" : "Open area"}
          </ButtonLink>
        ) : null}
        {s.links.pr ? (
          <ButtonLink size="sm" variant="ghost" href={s.links.pr} external icon={<ExternalIcon className="h-3.5 w-3.5" />}>
            Pull request
          </ButtonLink>
        ) : null}
      </div>
      {s.source === "run" ? (
        <section className="ses-block" aria-label="Steps and events">
          <SectionHeader label="What it's doing" />
          {run ? (
            <RunCard
              run={run}
              runs={runs.data?.runs ?? []}
              events={runs.data?.events ?? []}
              decisions={decisions.data?.decisions}
              onCompose={compose}
              onStop={stop}
              stopping={stopping}
              onStopping={setStopping}
              defaultOpen
            />
          ) : runs.isLoading ? (
            <p className="ses-note">Loading its steps…</p>
          ) : (
            <p className="ses-note">Its steps aren&apos;t available right now.</p>
          )}
        </section>
      ) : (
        <p className="ses-note">This is a chat turn in flight. Its transcript and approvals are in its chat.</p>
      )}
      <section className="ses-block" aria-label="Made">
        <SectionHeader label="Made" count={made.data?.length ?? undefined} />
        {made.data?.length ? (
          made.data.map((a) => (
            <Row
              key={a.id}
              href={`/make/${encodeURIComponent(a.id)}`}
              title={a.title}
              meta={`${ARTIFACT_KIND_LABEL[a.kind]} · ${ARTIFACT_STATE_LABEL[a.state]}`}
            />
          ))
        ) : made.isSuccess ? (
          <p className="ses-note">Nothing registered from this session yet.</p>
        ) : null}
      </section>
    </Page>
  );
}
