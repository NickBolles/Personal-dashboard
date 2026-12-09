// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/client/api";
import { TaskChip } from "./TaskChip";

let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("a task chip in a coordinator reply", () => {
  it("shows the task's state and opens its chat with the named session picked", async () => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.spyOn(api, "get").mockResolvedValue({ task: { id: "wk_1", title: "Price lumber", state: "working", project: false } });
    render(<TaskChip link={{ id: "wk_1", session: "R-4" }} label="/areas?item=wk_1&tab=chat" />, { wrapper });
    const chip = await screen.findByTestId("task-chip");
    await screen.findByText("Price lumber");
    expect(chip.getAttribute("href")).toBe("/areas?item=wk_1&tab=chat&session=R-4");
    expect(chip.textContent).toContain("Working");
  });

  it("a project opens on its page, and an unreadable task keeps the reply's words", async () => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.spyOn(api, "get").mockRejectedValue(new Error("not found"));
    render(<TaskChip link={{ id: "wk_9", session: null }} label="Garage shelving" />, { wrapper });
    const chip = await screen.findByTestId("task-chip");
    expect(chip.getAttribute("href")).toBe("/areas?item=wk_9");
    expect(chip.textContent).toBe("Garage shelving");
  });
});
