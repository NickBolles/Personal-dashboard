"use client";

/**
 * A task's Chat pane (objects plan, "Task page": a task HAS sessions). Across the top, the task's sessions: its main
 * chat, its other chats, and every agent run on it that does not happen in one of them (a Claude Duet or Codex run
 * registered through Atlas MCP, a coordinator run working from its own chat), each with what it is doing, and + New
 * for another chat on the task. Under it, the picked one: a chat as the shared thread (ChatThread) with replies that
 * fit what it is doing, or a run's own card with its steps and actions. Every session link in Atlas opens here
 * (`?session=`), so the task and the agents working on it are one place. While the task has nothing yet, a composer
 * whose first message creates its chat. Nothing is created before there is a message to put in it.
 */
import { ItemDecisions } from "@/components/decisions/DecisionBlock";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ChatThread } from "@/components/chat/ChatThread";
import { Composer } from "@/components/chat/Composer";
import { useChatAttachments } from "@/components/chat/Attachments";
import { useAssistantChoice } from "@/components/chat/backend";
import { NodeAgentChip, useNodeAgent } from "@/components/agents/NodeAgentChip";
import { SessionRunCard } from "@/components/sessions/SessionRunCard";
import { sessionStateWords, thingStateOf } from "@/components/sessions/SessionList";
import { useTaskSessions } from "@/components/sessions/TaskSessions";
import { Button, ButtonLink, ChipButton, Dialog, Segmented, StateDot, StateWord, useNow, useOnline, useToast, type ThingState } from "@/components/ui";
import { useWorkMutation } from "@/components/work/common";
import type { UndoOp } from "@/components/work/UndoBar";
import { api } from "@/lib/client/api";
import { setFirstRun } from "@/lib/client/first-run";
import { refreshSessionLists } from "@/lib/client/session-lists";
import { BACKEND_LABELS, type AssistantBackend } from "@/lib/assistant";
import { answererName } from "@/lib/chat/display";
import type { RunView } from "@/lib/hermes";
import { SMART_CAPABILITY } from "@/lib/jarvis-ui/types";
import { SESSION_STATE_LABEL, type Session } from "@/lib/sessions";
import { taskChats } from "@/lib/task-chat";
import { defaultThread, quickReplies, taskThreads, threadFor, type TaskThread } from "@/lib/task-threads";
import { relativeTime } from "@/lib/time";
import { STATUS_LABELS, type WorkDetail, type WorkEvent, type WorkItem, type WorkStatus } from "@/lib/work";
import "./task-chat.css";

const NO_COMMANDS = [] as const;
const NO_SESSIONS: Session[] = [];

/** A draft for the task's composer. `handoff`: it is a work packet's handoff, recorded on the task when it is sent. */
export type TaskDraft = { text: string; at: number; handoff?: boolean };

const DRAFTS: Record<string, string> = {
  retry: "Try again from where it failed.",
  resume: "Carry on from where you stopped.",
};

/** What a list row opened the task with: Steer (`?compose=1`, an empty draft that takes the cursor), Retry or Resume. */
export function draftFromUrl(): TaskDraft | undefined {
  if (typeof window === "undefined") return undefined;
  const q = new URLSearchParams(window.location.search);
  const text = DRAFTS[q.get("draft") ?? ""];
  if (text) return { text, at: Date.now() };
  return q.get("compose") === "1" ? { text: "", at: Date.now() } : undefined;
}

/** The session the address picks on this task's page (`?session=`), else null. */
function sessionFromUrl(taskId: string): string | null {
  if (typeof window === "undefined") return null;
  const q = new URLSearchParams(window.location.search);
  return q.get("item") === taskId ? q.get("session") : null;
}

/** Keep the pick in the address (replaced, not pushed: picking a session is not a page to go Back to). */
function writeSessionToUrl(taskId: string, id: string | null) {
  const url = new URL(window.location.href);
  if (url.searchParams.get("item") !== taskId) return;
  if (id) url.searchParams.set("session", id);
  else url.searchParams.delete("session");
  window.history.replaceState(window.history.state, "", url);
}

/** A thread's mark: what needs you is filled, running pulses, a chat with nothing in flight is quiet. */
function markOf(t: TaskThread): ThingState {
  return t.state ? thingStateOf({ state: t.state, outcome: t.outcome, stalled: t.stalled }) : "idle";
}

const short = (text: string, max = 28) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
/** What a chip says: the runtime, then main or what it is about. */
const chipLabel = (t: TaskThread) => (t.main ? `${t.runtime} · main` : t.title ? `${t.runtime} · ${short(t.title)}` : t.runtime);

/** The task's sessions across the top, the picked one marked; + New starts another chat on the task. */
function SessionRail({
  threads,
  picked,
  newing,
  onPick,
  onNew,
}: {
  threads: readonly TaskThread[];
  picked: string | null;
  newing: boolean;
  onPick: (t: TaskThread) => void;
  onNew: () => void;
}) {
  return (
    <div className="tc-rail" role="toolbar" aria-label="This task's sessions" data-scroll-x data-testid="task-sessions-rail">
      {threads.map((t) => {
        const on = !newing && t.key === picked;
        return (
          <ChipButton
            key={t.key}
            active={on}
            aria-pressed={on}
            className="tc-chip"
            title={[t.title, t.state ? SESSION_STATE_LABEL[t.state] : null].filter(Boolean).join(" · ")}
            // The chip shortens the title; its name carries all of it, so it can be found by what it is about.
            aria-label={[t.runtime, t.main ? "main" : t.title, t.state ? SESSION_STATE_LABEL[t.state] : null].filter(Boolean).join(" · ")}
            data-thread={t.key}
            data-state={t.state ?? "idle"}
            onClick={() => onPick(t)}
          >
            <StateDot state={markOf(t)} />
            <span className="tc-chip-text">{chipLabel(t)}</span>
          </ChipButton>
        );
      })}
      <ChipButton active={newing} aria-pressed={newing} className="tc-chip tc-chip-new" onClick={onNew} data-testid="task-new-chat">
        + New
      </ChipButton>
    </div>
  );
}

/** The picked session in one line: runtime and main, what it is doing and since when, and its details. */
function ThreadHead({ thread: t, onMakeMain }: { thread: TaskThread; onMakeMain?: () => void }) {
  const now = useNow(30_000);
  const mark = markOf(t);
  const words = t.live ? sessionStateWords(t.live, now) : t.updatedAt ? `Quiet · last ${relativeTime(t.updatedAt, now)}` : "Quiet";
  return (
    <div className="tc-head" data-testid="task-thread-head">
      <div className="tc-head-main">
        <span className="tc-head-who">
          {t.runtime}
          {t.main ? <span className="tc-head-main-tag"> · main</span> : null}
        </span>
        <span className="tc-head-state" data-dynamic>
          {mark === "idle" ? words : <StateWord state={mark}>{words}</StateWord>}
        </span>
        {t.step ? <span className="tc-head-step">{t.step}</span> : null}
      </div>
      <div className="tc-head-acts">
        {onMakeMain ? (
          <Button size="sm" variant="ghost" onClick={onMakeMain}>
            Make main
          </Button>
        ) : null}
        {t.sessionId ? (
          <ButtonLink size="sm" variant="ghost" href={`/sessions/${encodeURIComponent(t.sessionId)}`}>
            Details
          </ButtonLink>
        ) : null}
      </div>
    </div>
  );
}

/** Replies that fit what the session is doing. A tap puts one in the composer; nothing is sent until you send it. */
function QuickReplies({ replies, onPick }: { replies: readonly string[]; onPick: (text: string) => void }) {
  if (!replies.length) return null;
  return (
    <div className="tc-quick" role="group" aria-label="Quick replies" data-scroll-x data-testid="task-quick-replies">
      {replies.map((r) => (
        <ChipButton key={r} className="tc-chip" onClick={() => onPick(r)}>
          {r}
        </ChipButton>
      ))}
    </div>
  );
}

/** A run with no chat of this task's own: its card (steps, what it needs, Steer, Retry, Stop) and its links. */
function RunThread({ thread: t, session }: { thread: TaskThread; session: Session | undefined }) {
  return (
    <div className="tc-run" data-testid="task-run-thread">
      <h3 className="tc-run-title">{t.title}</h3>
      {session ? <SessionRunCard session={session} /> : <p className="tc-run-note">Loading its steps…</p>}
      <div className="tc-run-links">
        {t.chatId ? (
          <ButtonLink size="sm" variant="ghost" href={`/chat/${encodeURIComponent(t.chatId)}`}>
            Open the chat it runs in
          </ButtonLink>
        ) : null}
        {session?.links.pr ? (
          <ButtonLink size="sm" variant="ghost" href={session.links.pr} external>
            Pull request
          </ButtonLink>
        ) : null}
      </div>
    </div>
  );
}

export function TaskChat({
  d,
  scroll,
  prefill,
  onOp,
}: {
  d: WorkDetail;
  /** window: the page scrolls (a phone pane). element: the thread scrolls in its docked column. */
  scroll: "window" | "element";
  /** A draft to put in the composer (a work packet's handoff, or a row's Steer / Retry / Resume). */
  prefill?: TaskDraft;
  onOp: (op: UndoOp | null | undefined) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const taskId = d.item.id;
  const chats = useMemo(() => taskChats(d), [d]);
  const sessionsQ = useTaskSessions(taskId);
  const sessions = sessionsQ.data ?? NO_SESSIONS;
  const threads = useMemo(() => taskThreads({ taskId, chats, sessions }), [taskId, chats, sessions]);
  // Which session shows: the one the address names (a session link from anywhere in Atlas), else the main chat.
  const [asked, setAsked] = useState<string | null>(() => sessionFromUrl(taskId));
  const [newing, setNewing] = useState(false);
  // Another task in the same pane (a pick in a list beside it): start from what the address says for that one.
  const [shownTask, setShownTask] = useState(taskId);
  if (shownTask !== taskId) {
    setShownTask(taskId);
    setAsked(sessionFromUrl(taskId));
    setNewing(false);
  }
  useEffect(() => {
    const onPop = () => {
      setAsked(sessionFromUrl(taskId));
      setNewing(false);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [taskId]);
  // A draft from outside (a handoff, a row's Steer / Retry / Resume) is for the task's main chat.
  const [seenPrefill, setSeenPrefill] = useState(prefill?.at);
  if (prefill && prefill.at !== seenPrefill) {
    setSeenPrefill(prefill.at);
    setAsked(null);
    setNewing(false);
  }
  const [quick, setQuick] = useState<TaskDraft>();
  const draft = !quick ? prefill : !prefill || quick.at > prefill.at ? quick : prefill;
  const [promoting, setPromoting] = useState<TaskThread | null>(null);
  const promote = useWorkMutation(
    (sessionId: string) => api.post<{ item: WorkItem; op: UndoOp | null }>(`/api/work/items/${encodeURIComponent(taskId)}/chat/primary`, { sessionId }),
    {
      onSuccess: (r) => {
        setPromoting(null);
        onOp(r.op);
      },
    },
  );

  const named = threadFor(threads, asked);
  // A chat just made here is shown before the task's detail lists it.
  const fresh = !named && asked?.startsWith("chat:") ? asked.slice(5) : null;
  const waiting = !named && !fresh && !!asked && sessionsQ.isLoading;
  const thread = named ?? (fresh || waiting ? null : defaultThread(threads));
  const pick = (t: TaskThread) => {
    setNewing(false);
    setAsked(t.key);
    setQuick(undefined);
    writeSessionToUrl(taskId, t.kind === "chat" ? t.chatId : t.sessionId);
  };
  const created = (sessionId: string) => {
    setNewing(false);
    setAsked(`chat:${sessionId}`);
    writeSessionToUrl(taskId, sessionId);
  };

  if (!threads.length && !fresh) return <Starter d={d} scroll={scroll} prefill={prefill} mode="first" />;
  // With no main chat yet, the composer that makes one opens first; the sessions on the task are above it.
  const starting = newing || (!chats.primary && !asked && !fresh);
  const chatId = starting ? null : (fresh ?? (thread?.kind === "chat" ? thread.chatId : null));
  const body = starting ? (
    <Starter d={d} scroll={scroll} prefill={chats.primary ? undefined : prefill} mode={chats.primary ? "new" : "first"} onCreated={created} />
  ) : chatId ? (
    <ChatThread
      key={chatId}
      sessionId={chatId}
      frame="embedded"
      scroll={scroll}
      tail={
        <>
          {/* The task's open questions, answered here; the answer reaches the agent in this chat (task threads E1, E3). */}
          {thread?.main ? <ItemDecisions itemId={taskId} className="tc-questions" /> : null}
          {thread ? <QuickReplies replies={quickReplies(thread)} onPick={(text) => setQuick({ text, at: Date.now() })} /> : null}
        </>
      }
      prefill={draft}
      onForked={(session) => {
        // The fork is filed under this task as another chat; the main one stays main.
        toast(`Fork created: “${session.title}”. It is in this task's sessions.`, "ok");
        void qc.invalidateQueries({ queryKey: ["work"] });
        void refreshSessionLists(qc).catch(() => undefined);
      }}
    />
  ) : thread ? (
    <RunThread thread={thread} session={thread.live ?? undefined} />
  ) : (
    <p className="tc-run-note">Loading this session…</p>
  );
  return (
    <div className="tc-wrap" data-scroll={scroll} data-testid="task-chat">
      <div className="tc-top">
        <SessionRail threads={threads} picked={thread?.key ?? (fresh ? `chat:${fresh}` : null)} newing={starting} onPick={pick} onNew={() => setNewing(true)} />
        {thread && !starting ? (
          <ThreadHead thread={thread} onMakeMain={thread.kind === "chat" && !thread.main ? () => setPromoting(thread) : undefined} />
        ) : null}
      </div>
      {body}
      <Dialog
        open={!!promoting}
        onClose={() => setPromoting(null)}
        title="Make this the main chat?"
        description={`“${promoting?.title || "Chat"}” becomes the main chat of ${d.item.title}. The current one stays in this task's sessions. You can undo this.`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPromoting(null)} data-autofocus>
              Cancel
            </Button>
            <Button variant="primary" loading={promote.isPending} onClick={() => promoting?.chatId && promote.mutate(promoting.chatId)}>
              Make main
            </Button>
          </>
        }
      />
    </div>
  );
}

/** One line for a change on the task: what was recorded with it, else the status it moved to. */
function eventText(e: WorkEvent): string {
  if (e.reason) return e.reason;
  if (e.toStatus) return STATUS_LABELS[e.toStatus as WorkStatus] ?? e.toStatus;
  return e.kind.charAt(0).toUpperCase() + e.kind.slice(1);
}

/**
 * A composer that starts a chat. `first`: the task has no chat yet; the first message creates it (filed under the
 * task, on the agent that answers for its area), makes it the main chat and is sent into it. `new`: another chat on
 * the task, filed under it; the main chat stays main. Hermes or Claude can be picked when both are set up.
 */
function Starter({
  d,
  scroll,
  prefill,
  mode,
  onCreated,
}: {
  d: WorkDetail;
  scroll: "window" | "element";
  prefill?: TaskDraft;
  mode: "first" | "new";
  onCreated?: (sessionId: string) => void;
}) {
  const { item } = d;
  const assistant = useAssistantChoice();
  // Only a choice made here is sent: otherwise the chat goes to whatever answers for the task's area.
  const [backend, setBackend] = useState<AssistantBackend>();
  const qc = useQueryClient();
  const { toast } = useToast();
  const online = useOnline();
  const agent = useNodeAgent(item.id, item.updatedAt);
  const answerer = answererName({ agentProfile: agent?.routed ? agent.profile : null, assistant: "the assistant" });
  // Files need a conversation to be uploaded to: they are offered once the first message has made one.
  const attachments = useChatAttachments("");
  const [text, setText] = useState(prefill?.text ?? "");
  const [seenPrefill, setSeenPrefill] = useState(prefill?.at);
  if (prefill && prefill.at !== seenPrefill) {
    setSeenPrefill(prefill.at);
    setText(prefill.text);
  }
  const later = () => toast("Send a first message, then attach to this chat.", "neutral");
  const send = async (input: string, key: string) => {
    try {
      const chosen = backend ? { backend } : {};
      // A handoff put in this composer is recorded on the task with the chat it starts.
      const chat =
        mode === "first"
          ? await api.post<{ sessionId: string; created: boolean }>(`/api/work/items/${encodeURIComponent(item.id)}/chat`, {
              ...chosen,
              ...(prefill?.handoff ? { handoff: true } : {}),
            })
          : {
              sessionId: (await api.post<{ id: string }>("/api/hermes/sessions", { title: chatTitle(input), areaId: item.id, ...chosen })).id,
              created: true,
            };
      // The thread takes this send over as soon as it mounts: it shows the message at once and streams the reply.
      const run = api.post<RunView>(`/api/hermes/sessions/${encodeURIComponent(chat.sessionId)}/runs`, {
        input,
        idempotencyKey: key,
        capabilities: [SMART_CAPABILITY],
      });
      setFirstRun(chat.sessionId, { input, key, run });
      if (mode === "first")
        qc.setQueryData<WorkDetail>(["work", "item", item.id], (old) => (old ? { ...old, item: { ...old.item, primarySessionId: chat.sessionId } } : old));
      onCreated?.(chat.sessionId);
      void qc.invalidateQueries({ queryKey: ["work"] });
      void refreshSessionLists(qc).catch(() => undefined);
      return true;
    } catch (err) {
      toast(`Not sent: ${(err as Error).message}`, "danger");
      return false;
    }
  };
  const docked = scroll === "element";
  const happened = [...d.events].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 4);
  // On a page that scrolls, the pane fills what is left of the screen, so the composer rests at the bottom.
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || scroll !== "window") return;
    const place = () => el.style.setProperty("--chat-top", `${Math.max(0, Math.round(el.getBoundingClientRect().top + window.scrollY))}px`);
    place();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(document.body);
    return () => observer?.disconnect();
  }, [scroll]);
  return (
    <div ref={root} className="tc-first chat-page" data-scroll={scroll} data-testid={mode === "first" ? "task-no-chat" : "task-new-chat-pane"}>
      <div className="tc-first-body">
        {/* Beside Overview (docked) the summary and the log are already on screen: a thing is drawn once. */}
        <p className={docked ? "tc-first-what tc-first-quiet" : "tc-first-what"}>
          {mode === "first" ? "No dedicated chat on this task yet." : "A new chat on this task. The main chat stays as it is."}
        </p>
        {assistant.available.length > 1 ? (
          <Segmented
            label="Who answers"
            value={backend ?? assistant.backend}
            onChange={setBackend}
            options={assistant.available.map((b) => ({ value: b, label: BACKEND_LABELS[b].label }))}
          />
        ) : null}
        {mode === "first" && !docked && (item.summary || item.nextAction) ? <p className="tc-first-what">{item.summary || item.nextAction}</p> : null}
        {mode === "first" && happened.length && !docked ? (
          <ol className="tc-first-log" aria-label="What has happened">
            {happened.map((e) => (
              <li key={e.id}>
                <time dateTime={e.at} data-dynamic>
                  {relativeTime(e.at)}
                </time>
                <span>{eventText(e)}</span>
              </li>
            ))}
          </ol>
        ) : null}
      </div>
      <Composer
        surface={scroll === "element" ? "panel" : "page"}
        sessionId={null}
        text={text}
        onText={setText}
        answerer={answerer}
        placeholder="What should happen?"
        // Who gets the first message: the agent that answers for this task's area.
        lead={agent?.requested ? <NodeAgentChip nodeId={item.id} version={item.updatedAt} /> : undefined}
        online={online}
        context={[]}
        onRemoveContext={() => undefined}
        onAttach={later}
        attachments={{ ...attachments, add: later }}
        onSend={send}
        repo={d.area?.settings.defaultRepo ?? null}
        commands={NO_COMMANDS}
        keyPrefix="task"
        testIds={mode === "first" ? { input: "task-first-input", send: "task-first-send" } : { input: "task-new-input", send: "task-new-send" }}
      />
    </div>
  );
}

/** A new chat's title: the first line of its first message (the server masks anything that looks like a secret). */
function chatTitle(input: string): string {
  const line =
    input
      .split("\n")
      .find((l) => l.trim())
      ?.trim() ?? "";
  return line.length > 80 ? `${line.slice(0, 79)}…` : line || "Chat";
}
