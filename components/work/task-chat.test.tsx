// @vitest-environment jsdom
/**
 * A task's Chat pane: its sessions across the top (main chat, other chats, runs elsewhere), the picked one under
 * them, + New for another chat, and while there is no chat yet, a composer whose first message creates it.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/client/api";
import { takeFirstRun } from "@/lib/client/first-run";
import type { WorkDetail, WorkItem, WorkLink } from "@/lib/work";
import type { Session } from "@/lib/sessions";
import { TaskChat } from "./TaskChat";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => "/areas" }));
vi.mock("@/lib/client/idb", () => ({
  kvGet: vi.fn(async () => undefined),
  kvSet: vi.fn(async () => undefined),
  kvDel: vi.fn(async () => undefined),
  rememberSession: vi.fn(),
}));
// The thread itself has its own tests: here it only has to be the one that is mounted for the primary chat.
vi.mock("@/components/chat/ChatThread", () => ({
  ChatThread: (p: { sessionId: string; frame: string; scroll: string; lead: ReactNode; tail: ReactNode; prefill?: { text: string } }) => (
    <div data-testid="thread" data-session={p.sessionId} data-frame={p.frame} data-scroll={p.scroll} data-prefill={p.prefill?.text ?? ""}>
      {p.lead}
      {p.tail}
    </div>
  ),
}));
// A run's own card has its own tests.
vi.mock("@/components/sessions/SessionRunCard", () => ({
  SessionRunCard: (p: { session: { ref: string } }) => <div data-testid="run-card">{p.session.ref}</div>,
}));
vi.mock("@/components/decisions/DecisionBlock", () => ({ ItemDecisions: () => null }));

const at = "2026-11-20T10:00:00.000Z";
const item = (over: Partial<WorkItem> = {}): WorkItem => ({
  id: "t1",
  parentId: "p1",
  kind: "thread",
  title: "Standing desk",
  summary: "Three frames shortlisted. Budget not set.",
  nextAction: "",
  status: "captured",
  sortOrder: 0,
  startDate: null,
  targetDate: null,
  completedAt: null,
  settledKind: null,
  settledReason: null,
  archived: false,
  builtIn: false,
  validationDefault: null,
  sessionId: null,
  primarySessionId: null,
  settings: null,
  tags: [],
  assignee: null,
  decision: null,
  createdAt: at,
  updatedAt: at,
  ...over,
});
const conv = (sessionId: string, title: string): WorkItem =>
  item({ id: `c_${sessionId}`, parentId: "t1", kind: "conversation", title, sessionId, summary: "" });
const chatLink = (sessionId: string, title: string): WorkLink => ({
  id: `l_${sessionId}`,
  itemId: "t1",
  kind: "chat_session",
  targetId: sessionId,
  url: null,
  title,
  role: "source",
  externalState: null,
  stateChangedAt: null,
  checkedAt: null,
  checkError: null,
  checksState: null,
  checksAt: null,
  lineage: null,
  packetId: null,
  createdAt: at,
});
const detail = (over: Partial<WorkDetail> = {}): WorkDetail => ({
  item: item(),
  breadcrumb: [],
  children: [],
  links: [],
  packets: [],
  validations: [],
  events: [{ id: "e1", itemId: "t1", kind: "created", fromStatus: null, toStatus: "captured", reason: "Captured from Inbox", actor: "u", source: null, at }],
  lineage: [],
  settle: { allowed: false, reason: null },
  validationDefault: { value: "optional", explicit: false, areaId: null, areaTitle: null },
  area: null,
  githubRefresh: false,
  blockedBy: [],
  blocking: [],
  ...over,
});

const run = (over: Partial<Session> = {}): Session => ({
  id: "R-9",
  source: "run",
  ref: "R-9",
  title: "Compare desk frames",
  task: { id: "t1", title: "Standing desk" },
  area: null,
  unfiled: false,
  runtime: "Claude Duet",
  where: null,
  state: "running",
  outcome: null,
  stalled: false,
  step: "Reading reviews",
  decisionRef: null,
  startedAt: at,
  updatedAt: at,
  endedAt: null,
  parentRef: null,
  links: { task: "/areas?item=t1", chat: null, pr: null },
  ...over,
});

let client: QueryClient;
let sessions: Session[] = [];
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
  sessions = [];
  window.history.replaceState(null, "", "/areas?item=t1&tab=chat");
  vi.spyOn(api, "get").mockImplementation(async (path) => {
    if (path.startsWith("/api/agents/resolve")) return { requested: "homechief", profile: "homechief", routed: true, reason: "routed" };
    if (path === "/api/sessions?task=t1") return { sessions };
    if (path === "/api/assistant") return { backends: [{ id: "hermes", available: true }], defaultBackend: "hermes" };
    throw new Error(`Unexpected GET ${path}`);
  });
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
});

describe("a task with no chat yet", () => {
  it("lists a run that works from another chat beside the composer, without inventing a dedicated task chat", async () => {
    sessions = [run({ links: { task: null, chat: "/chat/api_1794613321_2fcac4e5", pr: null } })];
    const post = vi.spyOn(api, "post");
    render(<TaskChat d={detail()} scroll="element" onOp={() => undefined} />, { wrapper });

    expect(screen.getByText("No dedicated chat on this task yet.")).toBeTruthy();
    const rail = await screen.findByTestId("task-sessions-rail");
    const chip = await within(rail).findByRole("button", { name: /Claude Duet · Compare desk frames/ });
    // The composer that makes the task's chat is what shows first.
    expect(within(rail).getByTestId("task-new-chat").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(chip);
    expect(screen.getByTestId("task-run-thread")).toBeTruthy();
    expect(screen.getByTestId("run-card").textContent).toBe("R-9");
    expect(screen.getByRole("link", { name: "Open the chat it runs in" }).getAttribute("href")).toBe("/chat/api_1794613321_2fcac4e5");
    expect(screen.getByTestId("task-thread-head").textContent).toContain("Reading reviews");
    expect(screen.getByRole("link", { name: "Details" }).getAttribute("href")).toBe("/sessions/R-9");
    // The pick is kept in the address (replaced, not pushed).
    expect(window.location.search).toBe("?item=t1&tab=chat&session=R-9");
    expect(post).not.toHaveBeenCalled();
    expect(screen.queryByTestId("thread")).toBeNull();
  });

  it("shows what the task is and creates the chat with the first message, never before", async () => {
    const d = detail();
    client.setQueryData(["work", "item", "t1"], d);
    const post = vi.spyOn(api, "post").mockImplementation(async (path) => {
      if (path === "/api/work/items/t1/chat") return { sessionId: "sess-new", created: true };
      if (path === "/api/hermes/sessions/sess-new/runs") return { runId: "run-1", status: "running" };
      throw new Error(`Unexpected POST ${path}`);
    });
    render(<TaskChat d={d} scroll="window" onOp={() => undefined} />, { wrapper });
    expect(screen.getByTestId("task-no-chat")).toBeTruthy();
    expect(screen.getByText("No dedicated chat on this task yet.")).toBeTruthy();
    expect(screen.getByText("Three frames shortlisted. Budget not set.")).toBeTruthy();
    expect(screen.getByText("Captured from Inbox")).toBeTruthy();
    expect(screen.queryByTestId("thread")).toBeNull();
    // Looking at the tab asks for nothing.
    expect(post).not.toHaveBeenCalled();
    const input = screen.getByTestId("task-first-input");
    await act(async () => {
      fireEvent.change(input, { target: { value: "Price the three frames" } });
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("task-first-send"));
    });
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/hermes/sessions/sess-new/runs", expect.objectContaining({ input: "Price the three frames" })));
    // The chat is asked for first (no handoff: this was typed), and the task's cached detail now names it.
    expect(post.mock.calls[0]).toEqual(["/api/work/items/t1/chat", {}]);
    expect(client.getQueryData<WorkDetail>(["work", "item", "t1"])?.item.primarySessionId).toBe("sess-new");
    // The thread picks the send up from here when it mounts.
    expect(takeFirstRun("sess-new")?.input).toBe("Price the three frames");
  });

  it("a handoff put in the composer is sent as the first message and recorded with the chat it starts", async () => {
    const d = detail();
    const post = vi
      .spyOn(api, "post")
      .mockImplementation(async (path) =>
        path === "/api/work/items/t1/chat" ? { sessionId: "sess-h", created: true } : { runId: "run-2", status: "running" },
      );
    render(<TaskChat d={d} scroll="element" prefill={{ text: "# Handoff: Standing desk", at: 1, handoff: true }} onOp={() => undefined} />, { wrapper });
    const input = screen.getByTestId("task-first-input") as HTMLTextAreaElement;
    expect(input.value).toBe("# Handoff: Standing desk");
    expect(post).not.toHaveBeenCalled();
    // Docked beside Overview, the pane does not repeat the summary and the log that are already on screen.
    expect(screen.queryByText("Three frames shortlisted. Budget not set.")).toBeNull();
    expect(screen.queryByText("Captured from Inbox")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByTestId("task-first-send"));
    });
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/work/items/t1/chat", { handoff: true }));
    takeFirstRun("sess-h");
  });

  it("a draft a list row opened the task with (Retry, Resume) is a plain first message, not a handoff", async () => {
    const post = vi
      .spyOn(api, "post")
      .mockImplementation(async (path) =>
        path === "/api/work/items/t1/chat" ? { sessionId: "sess-r", created: true } : { runId: "run-3", status: "running" },
      );
    render(<TaskChat d={detail()} scroll="element" prefill={{ text: "Try again from where it failed.", at: 2 }} onOp={() => undefined} />, { wrapper });
    expect((screen.getByTestId("task-first-input") as HTMLTextAreaElement).value).toBe("Try again from where it failed.");
    await act(async () => {
      fireEvent.click(screen.getByTestId("task-first-send"));
    });
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/work/items/t1/chat", {}));
    takeFirstRun("sess-r");
  });

  it("keeps the words when the chat could not be started", async () => {
    vi.spyOn(api, "post").mockRejectedValue(new Error("Hermes is not answering"));
    render(<TaskChat d={detail()} scroll="window" onOp={() => undefined} />, { wrapper });
    const input = screen.getByTestId("task-first-input") as HTMLTextAreaElement;
    await act(async () => {
      fireEvent.change(input, { target: { value: "Price the frames" } });
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("task-first-send"));
    });
    await waitFor(() => expect(api.post).toHaveBeenCalled());
    expect(input.value).toBe("Price the frames");
    expect(screen.queryByTestId("thread")).toBeNull();
  });
});

describe("a task with a chat", () => {
  const withChats = () =>
    detail({
      item: item({ primarySessionId: "s-main" }),
      children: [conv("s-main", "Desk chat"), conv("s-old", "First look")],
      links: [chatLink("s-linked", "Loose notes")],
    });

  it("lists its sessions, main first, and mounts the shared thread on the main chat", async () => {
    sessions = [run({ id: "chat-r1", source: "chat", ref: null, runtime: "Hermes", links: { task: null, chat: "/chat/s-main", pr: null } }), run()];
    render(<TaskChat d={withChats()} scroll="element" prefill={{ text: "draft", at: 2 }} onOp={() => undefined} />, { wrapper });
    const thread = screen.getByTestId("thread");
    expect(thread.getAttribute("data-session")).toBe("s-main");
    expect(thread.getAttribute("data-frame")).toBe("embedded");
    expect(thread.getAttribute("data-scroll")).toBe("element");
    expect(thread.getAttribute("data-prefill")).toBe("draft");
    expect(screen.queryByTestId("task-no-chat")).toBeNull();
    const rail = screen.getByTestId("task-sessions-rail");
    await waitFor(() => expect(within(rail).getAllByRole("button")).toHaveLength(5));
    const chips = within(rail)
      .getAllByRole("button")
      .map((b) => b.textContent);
    // Main first, then what runs, then the other chats, then + New.
    expect(chips).toEqual(["Hermes · main", "Claude Duet · Compare desk frames", "Hermes · First look", "Hermes · Loose notes", "+ New"]);
    expect(
      within(rail)
        .getByRole("button", { name: /^Hermes · main/ })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    // The main chat is busy: the line says so, and the replies fit a session that is working.
    expect(screen.getByTestId("task-thread-head").textContent).toContain("Running");
    fireEvent.click(within(screen.getByTestId("task-quick-replies")).getByRole("button", { name: "How's it going?" }));
    expect(screen.getByTestId("thread").getAttribute("data-prefill")).toBe("How's it going?");
  });

  it("opens another chat in place, and Make main asks first, then swaps and hands back the undo", async () => {
    const onOp = vi.fn();
    const op = { id: "op1", kind: "primary_chat", label: "Primary chat changed" };
    const post = vi.spyOn(api, "post").mockResolvedValue({ item: item({ primarySessionId: "s-old" }), op });
    render(<TaskChat d={withChats()} scroll="window" onOp={onOp} />, { wrapper });
    fireEvent.click(within(screen.getByTestId("task-sessions-rail")).getByRole("button", { name: /^Hermes · First look/ }));
    expect(screen.getByTestId("thread").getAttribute("data-session")).toBe("s-old");
    expect(window.location.search).toBe("?item=t1&tab=chat&session=s-old");
    fireEvent.click(screen.getByRole("button", { name: "Make main" }));
    // Nothing changes until it is confirmed.
    expect(post).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "Make this the main chat?" });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Make main" }));
    });
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/work/items/t1/chat/primary", { sessionId: "s-old" }));
    await waitFor(() => expect(onOp).toHaveBeenCalledWith(op));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens the session the address names, from a session link anywhere in Atlas", async () => {
    sessions = [run({ state: "needs_input", step: "Which frame?" })];
    window.history.replaceState(null, "", "/areas?item=t1&tab=chat&session=R-9");
    render(<TaskChat d={withChats()} scroll="element" onOp={() => undefined} />, { wrapper });
    expect(await screen.findByTestId("task-run-thread")).toBeTruthy();
    expect(screen.queryByTestId("thread")).toBeNull();
    expect(screen.getByTestId("task-thread-head").textContent).toContain("Which frame?");
    // Back or Forward to an address without a session: the main chat.
    act(() => {
      window.history.replaceState(null, "", "/areas?item=t1&tab=chat");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(screen.getByTestId("thread").getAttribute("data-session")).toBe("s-main");
  });

  it("+ New starts another chat filed under the task; the main chat stays main", async () => {
    const post = vi.spyOn(api, "post").mockImplementation(async (path) => {
      if (path === "/api/hermes/sessions") return { id: "s-fresh" };
      if (path === "/api/hermes/sessions/s-fresh/runs") return { runId: "run-9", status: "running" };
      throw new Error(`Unexpected POST ${path}`);
    });
    render(<TaskChat d={withChats()} scroll="element" onOp={() => undefined} />, { wrapper });
    fireEvent.click(screen.getByTestId("task-new-chat"));
    expect(screen.getByText("A new chat on this task. The main chat stays as it is.")).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.change(screen.getByTestId("task-new-input"), { target: { value: "Check delivery dates\nfor all three" } });
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("task-new-send"));
    });
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/hermes/sessions", { title: "Check delivery dates", areaId: "t1" }));
    await waitFor(() => expect(screen.getByTestId("thread").getAttribute("data-session")).toBe("s-fresh"));
    expect(takeFirstRun("s-fresh")?.input).toBe("Check delivery dates\nfor all three");
    expect(window.location.search).toBe("?item=t1&tab=chat&session=s-fresh");
  });
});
