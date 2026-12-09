// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ExternalRun, ItemAgentInfo } from "@/lib/agent-runs";
import type { CoordinatorRunRow } from "@/lib/coordinator/runs-view";
import { itemWorkRows, taskFollowUp } from "@/lib/item-page";
import { FollowUpCard } from "./FollowUpCard";

const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const MIN = 60_000;
const run = (id: string, over: Partial<ExternalRun> = {}): ExternalRun => ({
  id,
  title: `Run ${id}`,
  profile: "devchief",
  state: "running",
  summary: null,
  prUrl: null,
  startedAt: iso(now - 300 * MIN),
  updatedAt: iso(now - MIN),
  ...over,
});
const tracked = (id: string, over: Partial<CoordinatorRunRow> = {}): CoordinatorRunRow =>
  ({
    id,
    ref: `R-${id}`,
    seq: 1,
    itemId: "a",
    title: `Run ${id}`,
    state: "running",
    stalled: false,
    parentRunId: null,
    pipeline: [],
    noticeCount: 0,
    ...over,
  }) as unknown as CoordinatorRunRow;
const info = (agentRuns: ExternalRun[]): ItemAgentInfo => ({
  itemId: "a",
  areaId: null,
  title: "Item",
  who: null,
  live: "running",
  liveAt: null,
  sessionId: null,
  runs: agentRuns.length,
  prs: [],
  report: null,
  progress: null,
  agentRuns,
});

afterEach(cleanup);

it("says which run needs a look and what it last said, and answers it in the task's chat; the run it left out is named beside it", () => {
  const rows = itemWorkRows({
    info: info([
      run("239", { profile: "chiefofstaff", title: "Review, watch CI and merge PR #2035", updatedAt: iso(now - 300 * MIN) }),
      run("240", { profile: "momentumchief", title: "Review and shepherd merge PR #2035", state: "waiting", summary: "Merged 273319ca; watching main CI." }),
    ]),
    runs: [tracked("239", { stalled: true }), tracked("240", { state: "waiting" })],
    now,
  });
  const f = taskFollowUp(rows, now)!;
  const onFollowUp = vi.fn();
  const onDetails = vi.fn();
  render(<FollowUpCard followUp={f} onFollowUp={onFollowUp} onDetails={onDetails} />);
  const card = within(screen.getByTestId("task-follow-up"));

  expect(card.getByText("Needs you")).toBeTruthy();
  expect(card.getByText("Review and shepherd merge PR #2035")).toBeTruthy();
  expect(card.getByTestId("follow-up-said").textContent).toContain("Merged 273319ca; watching main CI.");
  // Where the answer comes back is said, not left to be found.
  expect(card.getByText("Opens this task's chat. The answer comes back there.")).toBeTruthy();

  fireEvent.click(card.getByRole("button", { name: "Reply R-240 in this task's chat" }));
  expect(onFollowUp).toHaveBeenCalledWith(expect.objectContaining({ verb: "Reply", draft: "About R-240: " }));

  // Details and the other run open their rows on this page: nothing here leaves the task.
  fireEvent.click(card.getByRole("button", { name: "Details of R-240" }));
  expect(onDetails).toHaveBeenLastCalledWith(expect.objectContaining({ refId: "R-240" }));
  const also = within(card.getByTestId("follow-up-also"));
  expect(also.getByText("Stalled")).toBeTruthy();
  fireEvent.click(also.getByRole("button", { name: "Run R 239" }));
  expect(onDetails).toHaveBeenLastCalledWith(expect.objectContaining({ refId: "R-239" }));
  // No link to another chat or page.
  expect(card.queryAllByRole("link")).toHaveLength(0);
});

it("asks a silent run for a status and says how long it has been quiet", () => {
  const rows = itemWorkRows({ info: info([run("7", { updatedAt: iso(now - 125 * MIN) })]), runs: [tracked("7", { stalled: true })], now });
  const onFollowUp = vi.fn();
  render(<FollowUpCard followUp={taskFollowUp(rows, now)!} onFollowUp={onFollowUp} onDetails={() => undefined} />);
  const card = within(screen.getByTestId("task-follow-up"));
  expect(card.getByText("Stalled")).toBeTruthy();
  expect(card.getByText("no report for 2 h")).toBeTruthy();
  expect(card.queryByTestId("follow-up-said")).toBeNull();
  fireEvent.click(card.getByRole("button", { name: "Follow up R-7 in this task's chat" }));
  expect(onFollowUp.mock.calls[0]![0].draft).toMatch(/^About R-7: where are you on this\?/);
});
