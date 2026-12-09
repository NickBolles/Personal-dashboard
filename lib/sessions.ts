/**
 * Sessions (objects plan, "Sessions and artifacts in the model"): one agent run on one runtime, whatever recorded it.
 * There is no sessions table: the read model maps what already records agent work into one shape, here, as pure
 * functions (tested in test/sessions.test.ts). Sources:
 *
 * - Coordinator runs (agent_runs, R-n): every run an agent registered through Atlas MCP, a delegated sub-agent, a
 *   task run or a scheduled area run. Its state, events, PR and task come from the run itself.
 * - Hermes or Claude chat turns that are in flight (runs table) and are not already a run's own chat: a chat that
 *   is working, waiting on an approval, or reconnecting is a session while it lasts. A finished chat turn is chat
 *   history, not a session.
 *
 * Client-safe; the server side is server/sessions/read.ts.
 */
import type { AgentRunState } from "@/lib/agent-runs";

/** The five session states of the plan. */
export const SESSION_STATES = ["running", "needs_input", "your_turn", "paused", "ended"] as const;
export type SessionState = (typeof SESSION_STATES)[number];
export const SESSION_STATE_LABEL: Record<SessionState, string> = {
  running: "Running",
  needs_input: "Needs input",
  your_turn: "Your turn",
  paused: "Paused",
  ended: "Ended",
};

/** How a session that stopped ended (or why it is your turn): finished, failed, or stopped by someone. */
export type SessionOutcome = "done" | "failed" | null;

export type Session = {
  /** R-n for a coordinator run; `chat-<run id>` for a chat turn in flight. */
  id: string;
  source: "run" | "chat";
  /** R-n for a run (the same reference chat, Activity and push use). */
  ref: string | null;
  title: string;
  /** The task it works on; null when it was started on an area itself or is not filed anywhere. */
  task: { id: string; title: string } | null;
  area: { id: string; title: string } | null;
  /** Started outside any task or area. */
  unfiled: boolean;
  /** What runs it: Hermes, Claude, or the name the owner gave the agent's connection. */
  runtime: string;
  /** Where on that runtime, when the record says: the agent profile (left out for the default one). */
  where: string | null;
  state: SessionState;
  outcome: SessionOutcome;
  /** Still running but silent for 30 minutes (lib/agent-runs.ts isStalled). */
  stalled: boolean;
  /** The line under the title: what it is doing, waiting for or how it ended, in the source's own words. */
  step: string | null;
  /** The open decision (D-n) it waits on, when it raised one. */
  decisionRef: string | null;
  startedAt: string;
  updatedAt: string;
  endedAt: string | null;
  /** The run it was delegated from (sub-agent), as R-n. */
  parentRef: string | null;
  links: { task: string | null; chat: string | null; pr: string | null };
  /** The Hermes conversation behind it, when it has one: what gets filed under a task. */
  chatSessionId?: string | null;
};

/** A session that isn't on a task yet but has a conversation, so it can be filed under one. */
export const canFileSession = (s: Pick<Session, "task" | "chatSessionId">) => !s.task && !!s.chatSessionId;

/** The chat turn's run id for a chat session (`chat-<run id>`), which is what Stop takes. */
export const chatRunIdOf = (s: Pick<Session, "id" | "source">) => (s.source === "chat" && s.id.startsWith("chat-") ? s.id.slice(5) : null);

export const runtimeLabel = (s: Pick<Session, "runtime" | "where">) => (s.where ? `${s.runtime} · ${s.where}` : s.runtime);
/** Badges count only what needs you: Needs input and Your turn. */
export const needsYou = (s: Pick<Session, "state">) => s.state === "needs_input" || s.state === "your_turn";

const LOCAL_SESSION = /^(loc|lrn)_/;

/**
 * Runtime and where, from what the run recorded: the chat it runs in (a Claude chat in Atlas, else Hermes), else
 * the agent connection that registered it (the owner's name for that token). Nothing is guessed: no host names.
 */
export function runtimeOf(input: { sessionId?: string | null; tokenName?: string | null; tokenId?: string | null; profile?: string | null }): {
  runtime: string;
  where: string | null;
} {
  const profile = input.profile?.trim() && input.profile.trim().toLowerCase() !== "default" ? input.profile.trim() : null;
  if (input.sessionId && LOCAL_SESSION.test(input.sessionId)) return { runtime: "Claude", where: "Atlas" };
  if (input.sessionId || !input.tokenId) return { runtime: "Hermes", where: profile };
  const name = input.tokenName?.trim();
  return { runtime: name || "Agent", where: name && profile && name.toLowerCase().includes(profile.toLowerCase()) ? null : profile };
}

/** A coordinator run's state in the plan's words. A failed run is your turn (retry or drop it); interrupted is paused. */
export function sessionStateOfRun(
  state: AgentRunState,
  opts: { decision?: boolean; approval?: boolean } = {},
): { state: SessionState; outcome: SessionOutcome } {
  if (opts.approval && (state === "running" || state === "waiting")) return { state: "needs_input", outcome: null };
  switch (state) {
    case "running":
      return { state: "running", outcome: null };
    case "waiting":
      return { state: opts.decision ? "needs_input" : "your_turn", outcome: null };
    case "interrupted":
      return { state: "paused", outcome: null };
    case "failed":
      return { state: "your_turn", outcome: "failed" };
    case "done":
      return { state: "ended", outcome: "done" };
  }
}

/** A chat turn's phase (lib/hermes.ts RunPhase) in the plan's words; null once the turn has finished. */
export function sessionStateOfChat(status: string): SessionState | null {
  switch (status) {
    case "waiting_for_approval":
      return "needs_input";
    case "reconnecting":
    case "disconnected":
      return "paused";
    case "starting":
    case "queued":
    case "running":
    case "stopping":
      return "running";
    default:
      return null;
  }
}

const oneLine = (text: string | null | undefined, max = 160) => {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  return flat ? (flat.length > max ? `${flat.slice(0, max - 1)}…` : flat) : null;
};

export type RunInput = {
  ref: string;
  title: string;
  state: AgentRunState;
  stalled: boolean;
  summary: string | null;
  prUrl: string | null;
  item: { id: string; title: string; kind: string; parentId: string | null };
  area: { id: string; title: string } | null;
  profile: string;
  tokenId: string | null;
  tokenName: string | null;
  hermesSessionId: string | null;
  /** The newest event's summary (what it said last). */
  lastEvent: string | null;
  /** Open decision it raised. */
  decision: { ref: string; question: string } | null;
  /** Its chat is paused on an approval right now. */
  approval: boolean;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  parentRef: string | null;
  /** The task its conversation is filed under, when the run itself sits on an area or a conversation. */
  filedUnder?: { id: string; title: string } | null;
};

const isTask = (item: { kind: string; parentId: string | null }) => item.parentId !== null && item.kind !== "area" && item.kind !== "conversation";
const taskHref = (id: string) => `/areas?item=${encodeURIComponent(id)}`;
const safePr = (url: string | null) => (url && /^https:\/\/\S+$/i.test(url) ? url : null);

export function sessionOfRun(r: RunInput): Session {
  const { state, outcome } = sessionStateOfRun(r.state, { decision: !!r.decision, approval: r.approval });
  const { runtime, where } = runtimeOf({ sessionId: r.hermesSessionId, tokenId: r.tokenId, tokenName: r.tokenName, profile: r.profile });
  // A line that only repeats the session's title (a start event says its title) tells nothing; skip it for the next one.
  const fresh = (text: string | null | undefined) => {
    const line = oneLine(text);
    return line && line.toLowerCase() !== r.title.trim().toLowerCase() ? line : null;
  };
  const said = fresh(r.lastEvent);
  const summary = fresh(r.summary);
  const step =
    state === "needs_input"
      ? (fresh(r.decision?.question) ?? (r.approval ? "Waits for your approval" : summary))
      : state === "ended" || outcome === "failed" || state === "your_turn"
        ? (summary ?? said)
        : (said ?? summary);
  const task = isTask(r.item) ? { id: r.item.id, title: r.item.title } : (r.filedUnder ?? null);
  return {
    id: r.ref,
    source: "run",
    ref: r.ref,
    title: r.title,
    task,
    area: r.area,
    unfiled: !task && !r.area,
    runtime,
    where,
    state,
    outcome,
    stalled: r.state === "running" && r.stalled,
    step,
    decisionRef: r.decision?.ref ?? null,
    startedAt: r.startedAt,
    updatedAt: r.updatedAt,
    endedAt: state === "ended" || outcome === "failed" ? (r.finishedAt ?? r.updatedAt) : null,
    parentRef: r.parentRef,
    links: {
      task: taskHref(task?.id ?? r.item.id),
      chat: r.hermesSessionId ? `/chat/${encodeURIComponent(r.hermesSessionId)}` : null,
      pr: safePr(r.prUrl),
    },
    chatSessionId: r.hermesSessionId,
  };
}

export type ChatInput = {
  runId: string;
  sessionId: string;
  status: string;
  profile: string | null;
  /** The conversation's title (from the work tree), else null. */
  title: string | null;
  inputPreview: string | null;
  task: { id: string; title: string } | null;
  area: { id: string; title: string } | null;
  startedAt: string;
  updatedAt: string;
};

/** A chat turn in flight as a session; null when the turn has finished (then it is history, not a session). */
export function sessionOfChat(c: ChatInput): Session | null {
  const state = sessionStateOfChat(c.status);
  if (!state) return null;
  const { runtime, where } = runtimeOf({ sessionId: c.sessionId, profile: c.profile });
  const preview = oneLine(c.inputPreview, 120);
  return {
    id: `chat-${c.runId}`,
    source: "chat",
    ref: null,
    title: c.title?.trim() || c.task?.title || preview || "Chat",
    task: c.task,
    area: c.area,
    unfiled: !c.task && !c.area,
    runtime,
    where,
    state,
    outcome: null,
    stalled: false,
    step:
      state === "needs_input" ? "Waits for your approval" : state === "paused" ? "Reconnecting to its runtime" : preview ? `Replying to “${preview}”` : null,
    decisionRef: null,
    startedAt: c.startedAt,
    updatedAt: c.updatedAt,
    endedAt: null,
    parentRef: null,
    links: { task: c.task ? taskHref(c.task.id) : null, chat: `/chat/${encodeURIComponent(c.sessionId)}`, pr: null },
    chatSessionId: c.sessionId,
  };
}

/** How long an ended session stays in the sheet's Ended group. */
export const RECENT_ENDED_MS = 2 * 86_400_000;

export type SessionGroupKey = "needs" | "running" | "paused" | "ended";
export const SESSION_GROUP_LABEL: Record<SessionGroupKey, string> = { needs: "Needs you", running: "Running", paused: "Paused", ended: "Recently ended" };

/** The sheet's groups, by what they need from you: Needs you (Needs input, then Your turn), Running, Paused, recently Ended. */
export function groupSessions(sessions: readonly Session[], now: number = Date.now()): Record<SessionGroupKey, Session[]> {
  const newest = (a: Session, b: Session) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  const out: Record<SessionGroupKey, Session[]> = { needs: [], running: [], paused: [], ended: [] };
  for (const s of sessions) {
    if (needsYou(s)) out.needs.push(s);
    else if (s.state === "running") out.running.push(s);
    else if (s.state === "paused") out.paused.push(s);
    else if (now - Date.parse(s.endedAt ?? s.updatedAt) < RECENT_ENDED_MS) out.ended.push(s);
  }
  out.needs.sort((a, b) => Number(b.state === "needs_input") - Number(a.state === "needs_input") || newest(a, b));
  out.running.sort((a, b) => Number(a.stalled) - Number(b.stalled) || Date.parse(b.startedAt) - Date.parse(a.startedAt));
  out.paused.sort(newest);
  out.ended.sort(newest);
  return out;
}

/** The pill scopes everything: an area keeps its own sessions; Every area keeps them all. */
export function inArea(sessions: readonly Session[], areaId: string | null): Session[] {
  return areaId ? sessions.filter((s) => s.area?.id === areaId) : [...sessions];
}
