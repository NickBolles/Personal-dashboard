// @vitest-environment jsdom
/**
 * The top of a task's Overview: the latest report inline (folded, opening in full when it is an AI report), what
 * Atlas is doing (the live session's steps), and the status bar that is always the way into the chat.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/client/api";
import type { RunEvent } from "@/lib/cw-runs";
import type { Session } from "@/lib/sessions";
import { TaskDoing, TaskReportCard, TaskStatusBar } from "./TaskOverview";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => "/areas" }));

const wrap = (ui: ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const report = {
  key: "report:r1",
  title: "Mixer comparison so far",
  body: "Five mixers under $3,000.",
  at: new Date().toISOString(),
  state: "needs" as const,
  ref: null,
  reportId: "r1",
};

describe("TaskReportCard", () => {
  it("draws the report inline and opens an AI report in full", () => {
    const onOpen = vi.fn();
    wrap(<TaskReportCard report={report} onOpen={onOpen} />);
    const card = screen.getByTestId("task-report");
    expect(card.getAttribute("data-tone")).toBe("needs");
    expect(within(card).getByRole("heading", { name: "Mixer comparison so far" })).toBeTruthy();
    expect(within(card).getByText("Five mixers under $3,000.")).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "Open the full report" }));
    expect(onOpen).toHaveBeenCalledWith("r1");
  });
  it("says which run reported, and offers no full report for a run", () => {
    wrap(<TaskReportCard report={{ ...report, state: "working", ref: "R-7", reportId: null }} />);
    const card = screen.getByTestId("task-report");
    expect(card.getAttribute("data-tone")).toBe("work");
    expect(within(card).getByText(/^R-7 · /)).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "Open the full report" })).toBeNull();
  });
  it("draws nothing without a report", () => {
    wrap(<TaskReportCard report={null} />);
    expect(screen.queryByTestId("task-report")).toBeNull();
  });
});

describe("TaskDoing", () => {
  const session = {
    id: "R-4",
    source: "run",
    ref: "R-4",
    state: "running",
    runtime: "Claude Code",
    where: "Cloud",
    updatedAt: "2026-12-09T10:00:00Z",
  } as Session;
  const ev = (id: string, at: string, summary: string): RunEvent => ({ id, runId: "r", runRef: "R-4", type: "progress", summary, payload: {}, via: null, at });
  it("lists the live session's steps, the latest one in progress", async () => {
    vi.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (url.startsWith("/api/sessions?task=t1")) return { sessions: [session] };
      if (url.startsWith("/api/coordinator/runs/R-4/events"))
        return { events: [ev("1", "2026-12-09T10:00:00Z", "Read the issue"), ev("2", "2026-12-09T10:05:00Z", "Running the tests")] };
      throw new Error(`unexpected ${url}`);
    });
    wrap(<TaskDoing taskId="t1" />);
    const sec = await screen.findByTestId("task-doing");
    expect(within(sec).getByRole("heading").textContent).toContain("What Atlas is doing");
    expect(within(sec).getByRole("heading").textContent).toContain("Claude Code · Cloud");
    const steps = within(sec).getAllByRole("listitem");
    expect(steps.map((li) => li.getAttribute("data-mark"))).toEqual(["done", "now"]);
    expect(steps[1]!.textContent).toContain("Running the tests (in progress)");
  });
  it("draws nothing when no session is live", async () => {
    const get = vi.spyOn(api, "get").mockResolvedValue({ sessions: [{ ...session, state: "ended" }] });
    wrap(<TaskDoing taskId="t1" />);
    await vi.waitFor(() => expect(get).toHaveBeenCalled());
    expect(screen.queryByTestId("task-doing")).toBeNull();
  });
});

describe("TaskStatusBar", () => {
  it("still offers the chat when nothing is happening", () => {
    const onOpen = vi.fn();
    wrap(<TaskStatusBar status={null} onOpen={onOpen} idle="Chat about this task" />);
    fireEvent.click(screen.getByRole("button", { name: /Chat about this task/ }));
    expect(onOpen).toHaveBeenCalled();
  });
  it("draws nothing without a status or an idle line", () => {
    wrap(<TaskStatusBar status={null} onOpen={vi.fn()} />);
    expect(screen.queryByTestId("task-status")).toBeNull();
  });
});
