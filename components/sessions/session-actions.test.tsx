// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/ui";
import { api } from "@/lib/client/api";
import { sessionOfChat, type Session } from "@/lib/sessions";
import { SessionActions } from "./SessionView";

let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>
    <ToastProvider>{children}</ToastProvider>
  </QueryClientProvider>
);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const chat = (over: { task?: { id: string; title: string } | null } = {}) =>
  sessionOfChat({
    runId: "run1",
    sessionId: "hs_9",
    status: "running",
    profile: null,
    title: null,
    inputPreview: "Plan my week",
    task: over.task ?? null,
    area: null,
    startedAt: "2026-12-04T11:58:00Z",
    updatedAt: "2026-12-04T11:59:00Z",
  }) as Session;

const items = [
  { id: "a1", title: "Home", kind: "area", parentId: null },
  { id: "t1", title: "Garage shelving", kind: "thread", parentId: "a1" },
];

describe("a session's own actions", () => {
  it("files a loose session's conversation under the task picked", async () => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.spyOn(api, "get").mockResolvedValue({ items, linkedConversations: [] });
    const post = vi.spyOn(api, "post").mockResolvedValue({});
    render(<SessionActions session={chat()} />, { wrapper });
    fireEvent.click(screen.getByTestId("session-file"));
    const select = await screen.findByLabelText("Destination");
    await waitFor(() => expect(select.querySelectorAll("option").length).toBeGreaterThan(1));
    fireEvent.change(select, { target: { value: "t1" } });
    fireEvent.click(screen.getByRole("button", { name: "File here" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/work/conversations/file", { sessionId: "hs_9", itemId: "t1" }));
  });

  it("stops a chat turn in flight; a session already on a task has nothing to file", async () => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const post = vi.spyOn(api, "post").mockResolvedValue({});
    render(<SessionActions session={chat({ task: { id: "t1", title: "Garage shelving" } })} />, { wrapper });
    expect(screen.queryByTestId("session-file")).toBeNull();
    fireEvent.click(screen.getByTestId("session-stop"));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/hermes/runs/run1/stop"));
  });
});
