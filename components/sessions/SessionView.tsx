"use client";

import Link from "next/link";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, ButtonLink, EmptyState, Page, Row, SectionHeader, StateDot, StateWord, useNow, useToast } from "@/components/ui";
import { AreasIcon, ChatIcon, ExternalIcon } from "@/components/icons";
import { FileUnderDialog } from "@/components/work/conversations";
import { api } from "@/lib/client/api";
import { ARTIFACT_KIND_LABEL, ARTIFACT_STATE_LABEL, type Artifact } from "@/lib/artifacts";
import { canFileSession, chatRunIdOf, runtimeLabel, type Session } from "@/lib/sessions";
import type { ItemsResponse } from "@/lib/work";
import { taskChatHref } from "@/lib/task-threads";
import { relativeTime } from "@/lib/time";
import { sessionStateWords, thingStateOf } from "./SessionList";
import { SessionRunCard } from "./SessionRunCard";
import { SESSIONS_KEY, useSession } from "./useSessions";
import "./sessions.css";

/**
 * One session (objects plan, "Session view"): where it runs, its state, the task it is part of, then the run's own
 * card (what it needs, its pipeline, steps, sub-runs and events) with the actions runs already take: Steer or Reply,
 * Retry or Resume, Ask and Stop all go through Atlas's one composer and stop command. Then what it made.
 */
export function SessionView({ id }: { id: string }) {
  const now = useNow(30_000);
  const q = useSession(id);
  const s = q.data?.session;
  const made = useQuery({
    queryKey: ["artifacts", "session", id],
    queryFn: ({ signal }) => api.get<{ artifacts: Artifact[] }>("/api/artifacts", signal),
    enabled: !!s,
    select: (r) => r.artifacts.filter((a) => a.session?.id === id),
  });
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
  const state = thingStateOf(s);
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
      {s.step && s.source !== "run" ? <p className="ses-prov">{s.step}</p> : null}
      <div className="ses-acts">
        {/* A session on a task opens in the task's chat, with this session picked: the task and its agents in one place. */}
        {s.task ? (
          <ButtonLink size="sm" variant="secondary" href={taskChatHref(s.task.id, s.id)} icon={<ChatIcon className="h-3.5 w-3.5" />}>
            Open in the task chat
          </ButtonLink>
        ) : s.links.chat ? (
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
        <SessionActions session={s} />
      </div>
      {s.source === "run" ? (
        <section className="ses-block" aria-label="Steps and events">
          <SectionHeader label="What it's doing" />
          <SessionRunCard session={s} />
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

/**
 * What the owner can do to a session from its page beyond opening it: file one that isn't on a task yet under a task
 * (its conversation moves there, so the session shows in that task's chat), and stop a chat turn in flight. A run's
 * own Stop is on its card below.
 */
export function SessionActions({ session: s }: { session: Session }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [filing, setFiling] = useState(false);
  const items = useQuery({
    queryKey: ["work", "items", false],
    queryFn: () => api.get<ItemsResponse>("/api/work/items"),
    enabled: filing,
  });
  const file = useMutation({
    mutationFn: (itemId: string) => api.post("/api/work/conversations/file", { sessionId: s.chatSessionId, itemId }),
    onSuccess: (_r, itemId) => {
      setFiling(false);
      qc.invalidateQueries({ queryKey: SESSIONS_KEY });
      qc.invalidateQueries({ queryKey: ["work"] });
      const to = items.data?.items.find((i) => i.id === itemId)?.title;
      toast(to ? `Filed under ${to}` : "Filed", "ok");
    },
    onError: (e: Error) => toast(e.message, "danger"),
  });
  const runId = chatRunIdOf(s);
  const stop = useMutation({
    mutationFn: () => api.post(`/api/hermes/runs/${encodeURIComponent(runId!)}/stop`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: SESSIONS_KEY });
      toast("Stopped", "ok");
    },
    onError: (e: Error) => toast(e.message, "danger"),
  });
  const live = s.state !== "ended";
  return (
    <>
      {canFileSession(s) ? (
        <Button size="sm" variant="secondary" onClick={() => setFiling(true)} data-testid="session-file">
          File under a task…
        </Button>
      ) : null}
      {runId && live ? (
        <Button size="sm" variant="ghost" loading={stop.isPending} onClick={() => stop.mutate()} data-testid="session-stop">
          Stop
        </Button>
      ) : null}
      {filing && s.chatSessionId ? (
        <FileUnderDialog
          c={{ id: s.chatSessionId, title: s.title, suggestions: [] }}
          items={items.data?.items ?? []}
          busy={file.isPending}
          onClose={() => setFiling(false)}
          onFile={(itemId) => file.mutate(itemId)}
        />
      ) : null}
    </>
  );
}
