"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { AgentMark } from "@/components/brand/AgentMark";
import { LiveState, useAgentRuns } from "@/components/agents/AgentRuns";
import { Button, ButtonLink, Pill, ProgressBar, useNow, type KTone } from "@/components/ui";
import { SummaryCard } from "./SummaryCard";
import { AlertIcon, AreasIcon, BellIcon, BoltIcon, ChatIcon, ChevronIcon, ClockIcon, ExternalIcon, InboxIcon } from "@/components/icons";
import type { ActivityItem } from "@/lib/activity";
import { CHECKS_LABEL, DEPLOY_LABEL, whoLabel, type ItemAgentInfo, type PrState } from "@/lib/agent-runs";
import { api } from "@/lib/client/api";
import type { Decision } from "@/lib/cw-decisions";
import { changeChip, changeObject, itemCardModel } from "@/lib/coordinator/item-card";
import { ageLabel } from "@/lib/coordinator/needs";
import type { RunEvent } from "@/lib/cw-runs";
import { byNeed, cardStatus, runStatus, type RunStatus, eventAgo } from "@/lib/coordinator/run-card";
import type { CoordinatorRunRow } from "@/lib/coordinator/runs-view";
import { canHaveChat } from "@/lib/task-chat";
import { taskChatHref } from "@/lib/task-threads";
import { relativeTime } from "@/lib/time";
import type { ItemsResponse, WorkItem } from "@/lib/work";
import { useCoordinatorDecisions } from "../needs/useCoordinatorDecisions";
import { StatusChip } from "../running/RunCard";
import { useCoordinatorRuns } from "../running/useCoordinatorRuns";
import "../running/run-card.css";

/** How many changes a closed card shows; opening it shows them all. */
const CHANGES_SHOWN = 3;

export type ItemCardData = {
  items: readonly WorkItem[];
  agents: Record<string, ItemAgentInfo>;
  runs: readonly CoordinatorRunRow[];
  /** Recent run events (from the runs list), to tell a run with a failed step from one that is merely quiet. */
  events: readonly RunEvent[];
  decisions: readonly Decision[];
};
/**
 * Everything an item card reads, from the queries the app already keeps warm (items, agent runs, R-n runs, D-n
 * decisions). While cards are on screen the tree is refreshed every 30 s; the others poll on their own.
 */
export function useItemCardData(enabled = true): ItemCardData {
  const items = useQuery({
    queryKey: ["work", "items", false],
    queryFn: () => api.get<ItemsResponse>("/api/work/items"),
    enabled,
    refetchInterval: enabled ? 30_000 : false,
  });
  const agents = useAgentRuns(enabled);
  const runs = useCoordinatorRuns(false, enabled);
  const decisions = useCoordinatorDecisions();
  return {
    items: items.data?.items ?? [],
    agents: agents.data?.items ?? {},
    runs: runs.data?.runs ?? [],
    events: runs.data?.events ?? [],
    decisions: decisions.data?.decisions ?? [],
  };
}

/** One icon per kind of thing a chip points at, the same in the catch-up card and on item cards. */
const RUN_ICON: Record<RunStatus["key"], ReactNode> = {
  failed: <AlertIcon className="h-3 w-3" />,
  interrupted: <AlertIcon className="h-3 w-3" />,
  waiting: <BellIcon className="h-3 w-3" />,
  stuck: <AlertIcon className="h-3 w-3" />,
  working: <BoltIcon className="h-3 w-3" />,
  done: undefined,
};
const PR_TONE = (p: PrState): KTone => (p.state === "merged" ? "ai" : p.state === "closed" ? "neutral" : "ac");
const CHECK_TONE: Record<string, KTone> = { success: "ok", failure: "bad", pending: "wn" };
function PrLine({ pr }: { pr: PrState }) {
  const name = pr.title || pr.ref;
  return (
    <li className="ic-pr">
      {pr.url && /^https:\/\//i.test(pr.url) ? (
        <a href={pr.url} target="_blank" rel="noreferrer noopener" className="ic-pr-name">
          {name}
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      ) : (
        <span className="ic-pr-name">{name}</span>
      )}
      <span className="ic-pr-pills">
        <Pill tone={PR_TONE(pr)}>{pr.state ? pr.state[0]!.toUpperCase() + pr.state.slice(1) : "Not read yet"}</Pill>
        {pr.checks ? <Pill tone={CHECK_TONE[pr.checks] ?? "neutral"}>{CHECKS_LABEL[pr.checks] ?? pr.checks}</Pill> : null}
        {pr.deploy ? <Pill tone={pr.deploy === "live" ? "ok" : "wn"}>{DEPLOY_LABEL[pr.deploy]}</Pill> : null}
      </span>
    </li>
  );
}

export type ItemCardProps = {
  itemId: string;
  /** Shown until (or instead of) the item itself: an activity row always knows its item's title. */
  title: string;
  data: ItemCardData;
  /** What was done to it, newest first. Each row keeps its own Undo. */
  changes?: readonly ActivityItem[];
  undo?: (row: ActivityItem) => ReactNode;
  /** Jump to a decision (D-n) or a run (R-n) in the panel. */
  onRef?: (ref: string) => void;
  /** Start a question about this item in the chat. */
  onAsk?: (title: string) => void;
  defaultOpen?: boolean;
};

/** "Review D-4 · Rotate the newsletter key": a ref alone asks the owner to remember what it was. */
const named = (lead: string, title?: string | null) => (title?.trim() ? `${lead} · ${title.trim().replace(/\s+/g, " ").slice(0, 60)}` : lead);

/**
 * One item or project, readable at a glance: the one state that matters now (a decision waiting on you, a run
 * that failed or went quiet, an agent working, else its own status), where it sits, what is next and when it is
 * due, progress and pull requests, and the latest change. Chips jump to the decision or run; the arrow opens the
 * item; opening the card adds the rest of the changes, its summary, the last agent report and Ask.
 */
export function ItemCard({ itemId, title, data, changes = [], undo, onRef, onAsk, defaultOpen = false }: ItemCardProps) {
  const now = useNow();
  const [open, setOpen] = useState(defaultOpen);

  const detailId = useId();
  // A change made while this card is on screen slides in and glows once.
  const [since] = useState(() => Date.now());
  const item = data.items.find((i) => i.id === itemId);
  const agent = data.agents[itemId] ?? null;
  const model = item ? itemCardModel({ item, items: data.items, agent, runs: data.runs, decisions: data.decisions, now }) : null;
  const shown = open ? changes : changes.slice(0, CHANGES_SHOWN);
  const hidden = changes.length - shown.length;
  const overview = `/areas?item=${encodeURIComponent(itemId)}`;
  // A task opens on its chat (prototype: going straight into the agent chat); a project or area on its page.
  const href = item && canHaveChat(item) ? taskChatHref(itemId) : overview;
  const name = model?.title ?? title;
  // The run that most needs a look gets the visible chip.
  const runs = model ? [...byNeed(model.attention, data.events), ...model.working] : [];
  // An area's standing coordinator is on everything under it: only worth a line when it (or anyone) is actually
  // working, and not at all when the run chips below already say so.
  const busy = !!agent && agent.live !== "idle" && !runs.length;
  const who = agent?.who && (busy || agent.who.kind !== "coordinator") ? agent.who : null;
  const prs = agent?.prs ?? [];
  // One clock for the chip: how long the decision has waited, what the run last said, else when the item was edited.
  const lead = runs[0] ? runStatus(runs[0], now) : null;
  const detail = !model
    ? ""
    : model.headline.key === "needs" && model.decisions[0]
      ? `waiting ${ageLabel(model.decisions[0].createdAt, now)}`
      : model.headline.key !== "status" && lead
        ? `${runs[0]!.ref} · ${lead.detail}`
        : `edited ${eventAgo(new Date(Math.max(Date.parse(model.updatedAt), ...changes.map((c) => Date.parse(c.at)).filter(Number.isFinite))).toISOString(), now)}`;
  // The chip is the state; the item's own stage is only worth a word when it has moved past the default.
  const stage = model && model.headline.key !== "status" && model.status.label !== "Captured" ? `Stage: ${model.status.label}` : "";
  // Progress with nothing done yet is a count, not an empty bar.
  const progress = model?.progress && model.progress.total ? model.progress : null;
  const counted = progress && !progress.done ? `${progress.done} of ${progress.total} done` : "";
  const meta = model ? [model.path.join(" › "), stage, counted, ...model.tags.slice(0, 3).map((t) => `#${t}`)].filter(Boolean) : [];
  // Closed: one chip of each kind; the rest are one tap in.
  const chips = open ? 2 : 1;
  // On a task, the agent's chat opens in the task's chat with it picked; elsewhere, on its own.
  const inTask = !!item && canHaveChat(item);
  const agentHref = agent?.sessionId ? (inTask ? taskChatHref(itemId, agent.sessionId) : `/chat/${encodeURIComponent(agent.sessionId)}`) : null;
  const agentLabel = inTask ? "Open in the task chat" : "Agent conversation";
  // Everything this card can do, for a right-click or a long press.
  const router = useRouter();
  const actions = [
    { label: model ? `${model.kind} · ${model.headline.label}` : name, heading: true },
    { label: model ? `Open ${model.container ? model.kind.toLowerCase() : "task"}` : "Try opening it", onSelect: () => router.push(href) },
    href !== overview ? { label: "Open overview", onSelect: () => router.push(overview) } : null,
    onAsk ? { label: "Ask in chat", onSelect: () => onAsk(name) } : null,
    ...(model?.decisions ?? []).slice(0, 3).map((d) => ({ label: named(`Review ${d.ref}`, d.question), disabled: !onRef, onSelect: () => onRef?.(d.ref) })),
    ...runs.slice(0, 3).map((r) => ({ label: named(`Go to ${r.ref}`, r.title), disabled: !onRef, onSelect: () => onRef?.(r.ref) })),
    agentHref ? { label: agentLabel, onSelect: () => router.push(agentHref) } : null,
    { label: open ? "Close details" : "Open details", onSelect: () => setOpen((value) => !value) },
    model
      ? { label: "Copy link", onSelect: () => void navigator.clipboard?.writeText(new URL(href, window.location.origin).toString()).catch(() => undefined) }
      : null,
  ].filter((item) => item !== null);
  return (
    <SummaryCard
      label={name}
      actions={actions}
      className="ic"
      data-item={itemId}
      data-state={model?.headline.key ?? "unknown"}
      data-open={open || undefined}
      data-live={model?.headline.live || undefined}
    >
      <div className="ic-headrow">
        <Button
          variant="ghost"
          className="gc-run-body rc-head"
          data-density-skip
          aria-expanded={open}
          aria-controls={detailId}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="rc-top">
            {model ? (
              <StatusChip tone={model.headline.tone} live={model.headline.live} label={model.headline.label} detail={detail} />
            ) : (
              <span className="rc-status" />
            )}
            {model ? <span className="rc-ref">{model.kind}</span> : null}
            <ChevronIcon className={`rc-chevron h-4 w-4 ${open ? "-rotate-90" : "rotate-90"}`} />
          </span>
          <span className="rc-title line-clamp-2">{name}</span>
          {meta.length ? (
            <span className="rc-meta">
              {meta.map((part) => (
                <span key={part}>{part}</span>
              ))}
            </span>
          ) : null}
        </Button>
        {model ? (
          <Link className="ic-open" href={href} aria-label={`Open ${name}`} title={`Open ${model.container ? model.kind.toLowerCase() : "task"}`}>
            <ExternalIcon className="h-3.5 w-3.5" />
          </Link>
        ) : null}
      </div>
      {model?.next || model?.due ? (
        <p className="ic-next">
          {model.next ? (
            <span className="ic-next-text">
              <span className="ic-label">Next</span>
              {model.next}
            </span>
          ) : null}
          {model.due ? (
            <Pill tone={model.due.tone} className="ic-due">
              <ClockIcon className="h-3 w-3" />
              {model.due.label}
            </Pill>
          ) : null}
        </p>
      ) : null}
      {who || busy ? (
        <p className="ic-agent">
          {who ? <AgentMark name={who.kind === "person" ? null : who.name} busy={agent?.live === "running"} /> : null}
          {who ? <span className="ic-who">{whoLabel(who)}</span> : null}
          {agent && busy ? <LiveState live={agent.live} at={agent.liveAt} approval={agent.approval} /> : null}
        </p>
      ) : null}
      {progress && progress.done ? (
        <div className="ic-progress">
          <ProgressBar value={(progress.done / progress.total) * 100} tone="orb" label={`${progress.done} of ${progress.total} done`} />
          <span data-dynamic>
            {progress.done} of {progress.total} done
          </span>
        </div>
      ) : null}
      {model && (model.decisions.length || runs.length) ? (
        <div className="ic-jumps">
          {model.decisions.slice(0, chips).map((d) => (
            <Button
              key={d.id}
              variant="ghost"
              size="sm"
              className="rc-jump k-t-ac"
              icon={<InboxIcon className="h-3 w-3" />}
              disabled={!onRef}
              aria-label={`Review decision ${d.ref.replace("-", " ")}: ${d.question.slice(0, 80)}`}
              title={d.question}
              onClick={() => onRef?.(d.ref)}
            >
              Review {d.ref}
            </Button>
          ))}
          {model.decisions.length > chips ? (
            <Button variant="ghost" size="sm" className="ic-more" onClick={() => setOpen(true)} disabled={open}>
              +{model.decisions.length - chips} {model.decisions.length - chips === 1 ? "decision" : "decisions"}
            </Button>
          ) : null}
          {runs.slice(0, chips).map((r) => {
            const status = cardStatus(r, data.events, now);
            return (
              <Button
                key={r.id}
                variant="ghost"
                size="sm"
                className={`rc-jump k-t-${status.tone}`}
                icon={RUN_ICON[status.failedStep ? "failed" : status.key]}
                disabled={!onRef}
                aria-label={`Run ${r.ref.replace("-", " ")}: ${status.label}, ${r.title.slice(0, 80)}`}
                title={r.title}
                onClick={() => onRef?.(r.ref)}
              >
                {r.ref} {status.label.toLowerCase()}
              </Button>
            );
          })}
          {runs.length > chips ? (
            <Button variant="ghost" size="sm" className="ic-more" onClick={() => setOpen(true)} disabled={open}>
              +{runs.length - chips} {runs.length - chips === 1 ? "run" : "runs"}
            </Button>
          ) : null}
        </div>
      ) : null}
      {prs.length ? (
        <ul className="ic-prs" aria-label="Pull requests">
          {(open ? prs : prs.slice(0, 1)).map((pr, index) => (
            <PrLine key={`${pr.ref}:${index}`} pr={pr} />
          ))}
        </ul>
      ) : null}
      {shown.length ? (
        <ol className="rc-timeline ic-changes" aria-label={`Changes to ${name}`}>
          {shown.map((row, index) => (
            <li
              key={row.id}
              className={`rc-event k-t-${changeChip(row).tone}`}
              data-latest={index === 0 || undefined}
              data-new={Date.parse(row.at) > since || undefined}
            >
              <span className="rc-node" aria-hidden="true" />
              <span className="rc-event-main">
                <Pill tone={changeChip(row).tone} className="rc-event-chip">
                  {changeChip(row).label}
                </Pill>
                {changeObject(row) ? <span className="rc-event-text">{changeObject(row)}</span> : null}
              </span>
              <time className="rc-event-time" dateTime={row.at} title={new Date(row.at).toLocaleString()} data-dynamic>
                {now - Date.parse(row.at) < 60_000 ? "just now" : `${ageLabel(row.at, now)} ago`}
              </time>
              <span className="ic-undo">{undo?.(row)}</span>
            </li>
          ))}
        </ol>
      ) : null}
      {!open && hidden > 0 ? (
        <Button size="sm" variant="ghost" className="rc-earlier" icon={<ChevronIcon className="h-3 w-3 rotate-90" />} onClick={() => setOpen(true)}>
          {hidden === 1 ? "1 earlier change" : `${hidden} earlier changes`}
        </Button>
      ) : null}
      {open ? (
        <div className="rc-more" id={detailId}>
          {model?.summary ? <p className="rc-summary line-clamp-4">{model.summary}</p> : null}
          {agent?.report ? (
            <p className="ic-report">
              <span className="ic-report-head">
                <span className="ic-label">Last report</span>
                <span className="rc-event-time" data-dynamic>
                  {relativeTime(agent.report.at, now)}
                </span>
              </span>
              <span>
                {agent.report.title}
                {agent.report.summary ? `: ${agent.report.summary}` : ""}
              </span>
            </p>
          ) : null}
          {!model ? (
            <p className="rc-note">
              This item is no longer in your areas (archived or deleted); its changes are kept here. <Link href={href}>Try opening it</Link>
            </p>
          ) : null}
          <div className="rc-actions">
            {model ? (
              <ButtonLink size="sm" variant="ghost" className="rc-act" href={href} icon={<AreasIcon className="h-3.5 w-3.5" />}>
                Open {model.container ? model.kind.toLowerCase() : "task"}
              </ButtonLink>
            ) : null}
            {onAsk ? (
              <Button
                size="sm"
                variant="ghost"
                className="rc-act"
                icon={<ChatIcon className="h-3.5 w-3.5" />}
                aria-label={`Ask in chat about ${name}`}
                onClick={() => onAsk(name)}
              >
                Ask in chat
              </Button>
            ) : null}
            {agentHref ? (
              <ButtonLink size="sm" variant="ghost" className="rc-act" href={agentHref} icon={<ChatIcon className="h-3.5 w-3.5" />}>
                {agentLabel}
              </ButtonLink>
            ) : null}
          </div>
        </div>
      ) : null}
    </SummaryCard>
  );
}
