/**
 * A task's chat pane lists the task's sessions (objects plan, "Task page": a task HAS sessions). This is the rail of
 * that pane: the task's own chats (its main chat first, then the others filed under or linked to it) and every agent
 * run on the task that does not happen in one of them (a Claude Duet or Codex run registered through Atlas MCP, a
 * coordinator run that works from its own chat). Each entry carries what the session read model knows about it now
 * (lib/sessions.ts), so the rail can say what is running and what waits on you.
 *
 * Pure and client-safe (tested in test/task-threads.test.ts).
 */
import { runtimeLabel, runtimeOf, type Session, type SessionOutcome, type SessionState } from "@/lib/sessions";
import type { TaskChat } from "@/lib/task-chat";

export type TaskThread = {
  /** `chat:<chat session id>` or `run:<R-n>`. */
  key: string;
  kind: "chat" | "run";
  /** The conversation to show (a chat's own id; a run's chat when it has one elsewhere). */
  chatId: string | null;
  /** The session (lib/sessions.ts) to open as Details: the live one on a chat, the run itself. */
  sessionId: string | null;
  /** Runtime · where ("Hermes · momentumchief", "Claude · Atlas", "Claude Duet"). */
  runtime: string;
  title: string;
  /** The task's main (primary) chat. */
  main: boolean;
  /** What the session read model says now; null for a chat with nothing in flight. */
  state: SessionState | null;
  outcome: SessionOutcome;
  stalled: boolean;
  step: string | null;
  updatedAt: string | null;
  /** Every id that names this thread in an address (`?session=`): chat id, session ids, R-n refs. */
  ids: string[];
  /** The session that speaks for it now (the run itself, or what is in flight in a chat), else null. */
  live: Session | null;
};

/** The chat session id a session's chat link names (`/chat/<id>`), or null. */
export function chatIdOf(s: Pick<Session, "links">): string | null {
  const m = /^\/chat\/([^/?#]+)/.exec(s.links.chat ?? "");
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

/** Needs you first, then running, paused, idle chats, ended. */
const RANK: Record<SessionState | "idle", number> = { needs_input: 0, your_turn: 0, running: 1, paused: 2, idle: 3, ended: 4 };
const rank = (t: TaskThread) => RANK[t.state ?? "idle"];

/** The live session that speaks for a chat: one that needs you, else running, else the newest. */
function liveOf(list: Session[]): Session | null {
  if (!list.length) return null;
  return [...list].sort((a, b) => RANK[a.state] - RANK[b.state] || b.updatedAt.localeCompare(a.updatedAt))[0];
}

/**
 * The task's threads, main chat first, then by what they need from you, newest first within each. `sessions` is
 * GET /api/sessions?task=<id> (sessions on the task and on tasks inside it); only the task's own runs are listed.
 */
export function taskThreads(input: { taskId: string; chats: { primary: TaskChat | null; others: TaskChat[] }; sessions: readonly Session[] }): TaskThread[] {
  const { taskId, chats, sessions } = input;
  const own = sessions.filter((s) => s.task?.id === taskId);
  const chatList = [...(chats.primary ? [chats.primary] : []), ...chats.others];
  const chatIds = new Set(chatList.map((c) => c.sessionId));
  const byChat = new Map<string, Session[]>();
  for (const s of own) {
    const id = chatIdOf(s);
    if (id && chatIds.has(id)) byChat.set(id, [...(byChat.get(id) ?? []), s]);
  }
  const chatThreads: TaskThread[] = chatList.map((c) => {
    const on = byChat.get(c.sessionId) ?? [];
    const live = liveOf(on);
    const { runtime, where } = live ? { runtime: live.runtime, where: live.where } : runtimeOf({ sessionId: c.sessionId });
    return {
      key: `chat:${c.sessionId}`,
      kind: "chat",
      chatId: c.sessionId,
      sessionId: live?.id ?? null,
      runtime: runtimeLabel({ runtime, where }),
      title: c.title || (c.primary ? "Main chat" : "Chat"),
      main: c.primary,
      state: live?.state ?? null,
      outcome: live?.outcome ?? null,
      stalled: live?.stalled ?? false,
      step: live?.step ?? null,
      updatedAt: live?.updatedAt ?? c.at,
      ids: [c.sessionId, ...on.map((s) => s.id), ...on.flatMap((s) => (s.ref ? [s.ref] : []))],
      live,
    };
  });
  const runThreads: TaskThread[] = own
    .filter((s) => s.source === "run" && !(chatIdOf(s) && chatIds.has(chatIdOf(s)!)))
    .map((s) => ({
      key: `run:${s.ref ?? s.id}`,
      kind: "run",
      chatId: chatIdOf(s),
      sessionId: s.id,
      runtime: runtimeLabel(s),
      title: s.title,
      main: false,
      state: s.state,
      outcome: s.outcome,
      stalled: s.stalled,
      step: s.step,
      updatedAt: s.updatedAt,
      // Its chat names it too (a link to the chat it runs in, from a card or a row, opens it here).
      ids: [s.id, ...(s.ref ? [s.ref] : []), ...(chatIdOf(s) ? [chatIdOf(s)!] : [])],
      live: s,
    }));
  const main = chatThreads.filter((t) => t.main);
  const rest = [...chatThreads.filter((t) => !t.main), ...runThreads].sort((a, b) => rank(a) - rank(b) || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  return [...main, ...rest];
}

/** The thread an address names (`?session=` holds a chat id, a session id or an R-n), else null. */
export function threadFor(threads: readonly TaskThread[], id: string | null | undefined): TaskThread | null {
  if (!id) return null;
  return threads.find((t) => t.key === id || t.ids.includes(id)) ?? null;
}

/** Which thread opens first: the one the address names, else the main chat, else one that needs you, else the first. */
export function defaultThread(threads: readonly TaskThread[], asked?: string | null): TaskThread | null {
  return (
    threadFor(threads, asked) ?? threads.find((t) => t.main) ?? threads.find((t) => t.state === "needs_input" || t.state === "your_turn") ?? threads[0] ?? null
  );
}

/** Replies the composer offers for a thread, by what it is doing. They fill the composer; nothing is sent until you send. */
export function quickReplies(t: Pick<TaskThread, "state" | "outcome">): string[] {
  if (t.outcome === "failed") return ["What went wrong?", "Try again from where it failed."];
  switch (t.state) {
    case "running":
      return ["How's it going?", "Show me the plan", "What's left?"];
    case "needs_input":
    case "your_turn":
      return ["Tell me more", "Go with your suggestion"];
    case "paused":
      return ["Carry on from where you stopped."];
    default:
      return ["What's next?", "Start a follow-up"];
  }
}

/** A task chat address: the task page on its Chat pane with one session picked. */
export function taskChatHref(taskId: string, session?: string | null): string {
  const base = `/areas?item=${encodeURIComponent(taskId)}&tab=chat`;
  return session ? `${base}&session=${encodeURIComponent(session)}` : base;
}

/** Where a session opens: its task's chat with it picked, else its own page (unfiled, or started on an area). */
export function sessionHref(s: Pick<Session, "id" | "task">): string {
  return s.task ? taskChatHref(s.task.id, s.id) : `/sessions/${encodeURIComponent(s.id)}`;
}
