"use client";

/**
 * Sections of a task's Overview that the conversation feeds (task threads, step 1): the status bar at the bottom,
 * the decisions on the task (open and made), and what its chat made or linked. The chat's own "In this chat" sheet
 * reads the same data under the same query keys, so the two never disagree.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ChevronIcon } from "@/components/icons";
import { Button, KSpinner, Pill, RefPill, StateDot, StateWord, useNow } from "@/components/ui";
import { useTaskSessions } from "@/components/sessions/TaskSessions";
import { SafeMarkdown } from "@/components/work/ai/SafeMarkdown";
import { api } from "@/lib/client/api";
import type { RunEvent } from "@/lib/cw-runs";
import { runtimeLabel } from "@/lib/sessions";
import { doingSession, doingSteps, type TaskReport } from "@/lib/task-overview";
import type { ChatFileView } from "@/lib/chat-files";
import type { Decision } from "@/lib/cw-decisions";
import { ageLabel } from "@/lib/coordinator/needs";
import { coordHref } from "@/lib/item-page";
import type { WorkState } from "@/lib/work-words";
import type { PanelLink } from "@/server/chat/links";
import "./task-chat.css";

/** What the bar says: the state in the shared words, then what it is about. */
export type TaskStatus = { state: WorkState; text: string };

/**
 * The status bar at the bottom of a task's Overview: one line for what is happening on the task. A tap opens Chat,
 * where the same line sits above the composer. Nothing is drawn while nothing is happening.
 */
export function TaskStatusBar({ status, onOpen, idle }: { status: TaskStatus | null; onOpen: () => void; idle?: string }) {
  if (!status) {
    // Nothing is happening: the bar still offers the way into the task's chat (the prototype's peek card).
    if (!idle) return null;
    return (
      <div className="task-status" data-testid="task-status" data-idle>
        <Button variant="ghost" className="task-status-line" onClick={onOpen} data-density-skip>
          <span className="task-status-text">{idle}</span>
          <ChevronIcon className="task-status-chev h-3.5 w-3.5" />
        </Button>
      </div>
    );
  }
  return (
    <div className="task-status" data-testid="task-status">
      <Button variant="ghost" className="task-status-line" onClick={onOpen} aria-label={`${status.text}. Open chat`} data-density-skip>
        <StateDot state={status.state} />
        <strong>
          <StateWord state={status.state} />
        </strong>
        <span className="task-status-text">{status.text}</span>
        <ChevronIcon className="task-status-chev h-3.5 w-3.5" />
      </Button>
    </div>
  );
}

/** Every decision on the task, open first, then the ones made (newest first). */
export function useTaskDecisions(itemId: string, enabled = true) {
  return useQuery({
    queryKey: ["work", "coordinator", "decisions", "all"],
    queryFn: ({ signal }) => api.get<{ decisions: Decision[] }>("/api/coordinator/decisions?state=all", signal),
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
    select: (r) =>
      r.decisions
        .filter((x) => x.itemId === itemId && (x.state === "open" || x.state === "answered" || x.state === "defaulted"))
        .sort((a, b) => Number(b.state === "open") - Number(a.state === "open") || b.createdAt.localeCompare(a.createdAt)),
  });
}

/** Decisions: the questions asked on this task and what was chosen. An open one opens where it is answered. */
export function TaskDecisions({ itemId, decisions }: { itemId: string; decisions: readonly Decision[] }) {
  const router = useRouter();
  const now = useNow();
  if (!decisions.length) return null;
  return (
    <section className="ip-sec" aria-labelledby="ip-decisions-h" data-testid="item-decisions">
      <h3 id="ip-decisions-h" className="ip-label">
        Decisions <span className="ip-count">· {decisions.length}</span>
      </h3>
      <ul className="ip-decisions">
        {decisions.map((x) => {
          const open = x.state === "open";
          return (
            <li key={x.id} className="ip-decision" data-open={open || undefined}>
              <RefPill id={x.ref} onClick={open ? () => router.push(coordHref(itemId, "needs", x.ref)) : undefined} />
              <span className="ip-decision-q">
                {x.question}
                {x.answeredChoice ? <b>: {x.answeredChoice}</b> : null}
              </span>
              <span className="ip-decision-at" data-dynamic>
                {open ? "open" : ageLabel(x.answeredAt ?? x.updatedAt, now)}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export type ChatMade = { key: string; kind: "Pull request" | "Issue" | "Artifact" | "Link" | "File"; title: string; href: string | null; note: string };

const linkKindOf = (l: PanelLink): ChatMade["kind"] =>
  l.kind === "artifact" ? "Artifact" : l.kind === "github" ? (l.ghType === "pull" ? "Pull request" : l.ghType === "issue" ? "Issue" : "Link") : "Link";
const fileSize = (bytes: number) => (bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/**
 * What the task's chat made or linked (pull requests, artifacts, links, files sent in it), read under the query
 * keys the chat's own panel uses. `skip` holds the URLs the task already lists itself.
 */
export function useChatMade(sessionId: string | null, skip: ReadonlySet<string>, enabled = true): ChatMade[] {
  const on = !!sessionId && enabled;
  const links = useQuery({
    queryKey: ["chat-links", sessionId],
    queryFn: () => api.get<{ links: PanelLink[] }>(`/api/hermes/sessions/${encodeURIComponent(sessionId!)}/links-panel`),
    enabled: on,
    staleTime: 15_000,
  });
  const files = useQuery({
    queryKey: ["chat-files", sessionId],
    queryFn: () => api.get<{ files: ChatFileView[] }>(`/api/hermes/sessions/${encodeURIComponent(sessionId!)}/files`).then((r) => r.files),
    enabled: on,
    staleTime: 30_000,
  });
  if (!on) return [];
  const rank: Record<ChatMade["kind"], number> = { "Pull request": 0, Issue: 1, Artifact: 2, File: 3, Link: 4 };
  return [
    ...(links.data?.links ?? [])
      .filter((l) => !skip.has(l.url))
      .map((l): ChatMade => ({
        key: l.url,
        kind: linkKindOf(l),
        title: l.title || l.url,
        href: l.url,
        note: [l.state, l.pinned ? "pinned" : ""].filter(Boolean).join(" · "),
      })),
    ...(files.data ?? [])
      .filter((f) => f.sentAt)
      .map((f): ChatMade => ({ key: `file:${f.id}`, kind: "File", title: f.name, href: null, note: fileSize(f.bytes) })),
  ].sort((a, b) => rank[a.kind] - rank[b.kind]);
}

/** Rows for what the chat made, in the task page's link-row shape. */
export function ChatMadeRows({ made }: { made: readonly ChatMade[] }) {
  return (
    <>
      {made.map((m) => (
        <li key={m.key} className="ip-linkrow" data-testid="made-row" data-kind={m.kind}>
          <div className="ip-linkrow-main">
            <p className="ip-linkrow-t">
              <Pill tone={m.kind === "Pull request" || m.kind === "Issue" ? "ac" : m.kind === "Link" ? "neutral" : "inf"}>{m.kind}</Pill>
              {m.href ? (
                <a href={m.href} target="_blank" rel="noreferrer noopener" className="ip-linkrow-name" aria-label={`Open: ${m.title} (opens in a new tab)`}>
                  {m.title}
                </a>
              ) : (
                <span className="ip-linkrow-name">{m.title}</span>
              )}
            </p>
            <p className="ip-linkrow-s">
              <span>{["from the chat", m.note].filter(Boolean).join(" · ")}</span>
            </p>
          </div>
        </li>
      ))}
    </>
  );
}

/** The report card's body is cut at this height (px) with a fade, until "Show all". */
const FOLD_PX = 176;

/** A block cut to a few lines with a fade, and "Show all" / "Show less" when there is more. */
function Fold({ id, children }: { id: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setLong(el.scrollHeight > FOLD_PX + 4);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <>
      <div ref={ref} id={id} className="ip-fold" data-cut={long && !open ? "" : undefined}>
        {children}
      </div>
      {long ? (
        <Button variant="ghost" size="sm" className="ip-more" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
          {open ? "Show less" : "Show all"}
        </Button>
      ) : null}
    </>
  );
}

/**
 * The latest report on the task, inline under Next: its title, who said it and when, and the body folded to a few
 * lines. An AI report also opens in full (its actions are there).
 */
export function TaskReportCard({ report, onOpen }: { report: TaskReport | null; onOpen?: (reportId: string) => void }) {
  const now = useNow();
  if (!report) return null;
  const tone =
    report.state === "needs" ? "needs" : report.state === "done" ? "done" : report.state === "failed" || report.state === "stalled" ? "failed" : "work";
  return (
    <section className="ip-sec ip-report" aria-labelledby="ip-report-h" data-testid="task-report" data-tone={tone}>
      <div className="ip-report-head">
        <h3 id="ip-report-h" className="ip-report-t">
          {report.title}
        </h3>
        <span className="ip-report-meta" data-dynamic>
          {[report.ref ?? "Report", report.at ? ageLabel(report.at, now) : null].filter(Boolean).join(" · ")}
        </span>
      </div>
      <Fold id={`ip-report-${report.key.replace(/[^\w-]/g, "-")}`}>
        <SafeMarkdown text={report.body} className="ai-md ip-report-body" />
      </Fold>
      {report.reportId && onOpen ? (
        <Button variant="ghost" size="sm" className="ip-link" onClick={() => onOpen(report.reportId!)}>
          Open the full report
        </Button>
      ) : null}
    </section>
  );
}

/**
 * What Atlas is doing: the live session's steps, oldest first, the latest one spinning while it runs. Drawn only
 * while a session on the task is live and has reported more than one step.
 */
export function TaskDoing({ taskId }: { taskId: string }) {
  const sessions = useTaskSessions(taskId);
  const live = doingSession(sessions.data ?? []);
  const events = useQuery({
    queryKey: ["work", "coordinator", "run-events", live?.ref],
    queryFn: ({ signal }) => api.get<{ events: RunEvent[] }>(`/api/coordinator/runs/${encodeURIComponent(live!.ref!)}/events?limit=50`, signal),
    enabled: !!live?.ref,
    refetchInterval: live?.state === "running" ? 15_000 : false,
  });
  if (!live) return null;
  const steps = doingSteps(events.data?.events ?? [], live);
  if (!steps.length) return null;
  return (
    <section className="ip-sec" aria-labelledby="ip-doing-h" data-testid="task-doing">
      <h3 id="ip-doing-h" className="ip-label ip-doing-h">
        What Atlas is doing <span className="ip-count">· {runtimeLabel(live)}</span>
      </h3>
      <ol className="ip-steps" aria-label="Steps so far, oldest first">
        {steps.map((step) => (
          <li key={step.id} className="ip-step" data-mark={step.mark}>
            <span className="ip-step-mark" aria-hidden>
              {step.mark === "done" ? <StateDot state="done" /> : step.mark === "now" ? <KSpinner /> : <span className="ip-step-ring" />}
            </span>
            <span className="ip-step-t">
              {step.text}
              {step.mark === "now" ? (
                <span className="sr-only"> (in progress)</span>
              ) : step.mark === "waiting" ? (
                <span className="sr-only"> (waiting)</span>
              ) : null}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
