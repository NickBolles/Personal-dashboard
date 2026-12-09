/** A task chat's session rail (lib/task-threads.ts). */
import { describe, expect, it } from "vitest";
import { chatIdOf, defaultThread, quickReplies, sessionHref, taskChatHref, taskThreads, threadFor } from "@/lib/task-threads";
import type { Session } from "@/lib/sessions";
import type { TaskChat } from "@/lib/task-chat";

const T = "wk_task";

function session(over: Partial<Session> & Pick<Session, "id">): Session {
  return {
    source: "run",
    ref: over.id.startsWith("R-") ? over.id : null,
    title: "A run",
    task: { id: T, title: "The task" },
    area: { id: "wk_area", title: "Area" },
    unfiled: false,
    runtime: "Hermes",
    where: null,
    state: "running",
    outcome: null,
    stalled: false,
    step: null,
    decisionRef: null,
    startedAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    endedAt: null,
    parentRef: null,
    links: { task: `/areas?item=${T}`, chat: null, pr: null },
    ...over,
  };
}

const chat = (sessionId: string, primary = false, at = "2026-12-01T09:00:00.000Z"): TaskChat => ({
  sessionId,
  title: primary ? "Main" : `Chat ${sessionId}`,
  primary,
  source: "filed",
  at,
});

describe("chatIdOf", () => {
  it("reads the chat id from a session's chat link", () => {
    expect(chatIdOf(session({ id: "R-1", links: { task: null, chat: "/chat/loc_a%2Fb", pr: null } }))).toBe("loc_a/b");
    expect(chatIdOf(session({ id: "R-1" }))).toBeNull();
  });
});

describe("taskThreads", () => {
  it("puts the main chat first, folds runs in a task chat into it, and lists other runs by what they need", () => {
    const threads = taskThreads({
      taskId: T,
      chats: { primary: chat("loc_main", true), others: [chat("hs_old", false, "2026-11-01T00:00:00.000Z")] },
      sessions: [
        session({ id: "R-1", runtime: "Claude", where: "Atlas", links: { task: null, chat: "/chat/loc_main", pr: null }, step: "Writing tests" }),
        session({ id: "R-2", runtime: "Claude Duet", state: "ended", outcome: "done", updatedAt: "2026-12-02T00:00:00.000Z" }),
        session({ id: "R-3", runtime: "Codex", state: "needs_input", step: "Which branch?" }),
        // A run on a task inside this one is not this task's thread.
        session({ id: "R-4", task: { id: "wk_child", title: "Child" } }),
      ],
    });
    expect(threads.map((t) => t.key)).toEqual(["chat:loc_main", "run:R-3", "chat:hs_old", "run:R-2"]);
    const main = threads[0];
    expect(main).toMatchObject({ kind: "chat", main: true, runtime: "Claude · Atlas", state: "running", step: "Writing tests", sessionId: "R-1" });
    expect(main.ids).toEqual(expect.arrayContaining(["loc_main", "R-1"]));
    expect(threads[1]).toMatchObject({ kind: "run", runtime: "Codex", state: "needs_input", sessionId: "R-3" });
    expect(threads[2]).toMatchObject({ kind: "chat", state: null, runtime: "Hermes", main: false });
  });

  it("names a chat's runtime from its id when nothing runs in it", () => {
    const [t] = taskThreads({ taskId: T, chats: { primary: chat("loc_x", true), others: [] }, sessions: [] });
    expect(t.runtime).toBe("Claude · Atlas");
    expect(t.state).toBeNull();
  });

  it("lets the session that needs you speak for a chat over one that runs", () => {
    const [t] = taskThreads({
      taskId: T,
      chats: { primary: chat("hs_1", true), others: [] },
      sessions: [
        session({ id: "chat-r9", source: "chat", links: { task: null, chat: "/chat/hs_1", pr: null } }),
        session({ id: "R-7", state: "needs_input", links: { task: null, chat: "/chat/hs_1", pr: null } }),
      ],
    });
    expect(t.state).toBe("needs_input");
    expect(t.sessionId).toBe("R-7");
    expect(t.ids).toEqual(expect.arrayContaining(["hs_1", "chat-r9", "R-7"]));
  });
});

describe("picking a thread", () => {
  const threads = taskThreads({
    taskId: T,
    chats: { primary: chat("loc_main", true), others: [] },
    sessions: [
      session({ id: "R-3", state: "needs_input" }),
      session({ id: "chat-r1", source: "chat", links: { task: null, chat: "/chat/loc_main", pr: null } }),
    ],
  });

  it("finds the thread an address names by chat id, session id or key", () => {
    expect(threadFor(threads, "R-3")?.key).toBe("run:R-3");
    expect(threadFor(threads, "chat-r1")?.key).toBe("chat:loc_main");
    expect(threadFor(threads, "run:R-3")?.key).toBe("run:R-3");
    expect(threadFor(threads, "nope")).toBeNull();
  });

  it("opens the named thread, else the main chat, else one that needs you", () => {
    expect(defaultThread(threads, "R-3")?.key).toBe("run:R-3");
    expect(defaultThread(threads, "gone")?.key).toBe("chat:loc_main");
    const noMain = threads.filter((t) => !t.main);
    expect(defaultThread(noMain)?.key).toBe("run:R-3");
    expect(defaultThread([])).toBeNull();
  });
});

describe("quickReplies", () => {
  it("offers replies by what the session is doing", () => {
    expect(quickReplies({ state: "running", outcome: null })).toContain("How's it going?");
    expect(quickReplies({ state: "needs_input", outcome: null })).toContain("Tell me more");
    expect(quickReplies({ state: "your_turn", outcome: "failed" })).toContain("What went wrong?");
    expect(quickReplies({ state: null, outcome: null })).toContain("What's next?");
  });
});

describe("addresses", () => {
  it("opens a filed session in its task's chat and an unfiled one on its own page", () => {
    expect(taskChatHref("wk_a")).toBe("/areas?item=wk_a&tab=chat");
    expect(sessionHref({ id: "R-5", task: { id: "wk_a", title: "A" } })).toBe("/areas?item=wk_a&tab=chat&session=R-5");
    expect(sessionHref({ id: "R-6", task: null })).toBe("/sessions/R-6");
  });
});
