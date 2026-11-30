// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { CommitmentList, CommitmentView } from "@/lib/values";

const post = vi.fn();
vi.mock("@/lib/client/api", () => ({ api: { get: vi.fn(), post: (...a: unknown[]) => post(...a), put: vi.fn(), patch: vi.fn() } }));

const { Commitments } = await import("./LifeBalance");
const { COMMITMENTS_KEY } = await import("./useValues");

afterEach(() => {
  cleanup();
  post.mockReset();
});

const one = (over: Partial<CommitmentView> = {}): CommitmentView => ({
  id: "cmt_1",
  title: "Read before bed",
  lifeArea: null,
  targetPerWeek: 1,
  countedBy: "manual",
  match: null,
  count: 0,
  reachedOn: null,
  checked: [],
  ...over,
});

function mount(list: CommitmentList) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(COMMITMENTS_KEY, list);
  render(
    <QueryClientProvider client={qc}>
      <Commitments />
    </QueryClientProvider>,
  );
  return qc;
}

const LIST: CommitmentList = { start: "2026-06-15", today: "2026-06-17", commitments: [one()] };

it("shows a day box for each day so far and names Archive by the commitment", () => {
  mount(LIST);
  expect(screen.getAllByRole("checkbox").map((b) => (b as HTMLInputElement).labels?.[0]?.textContent)).toEqual(["Mon", "Tue", "Wed"]);
  expect(screen.getByRole("button", { name: "Archive: Read before bed" })).toBeTruthy();
  expect(screen.getByText("0 of 1")).toBeTruthy();
});

it("a tick shows at once, then the saved count", async () => {
  let resolve!: (v: CommitmentList) => void;
  post.mockReturnValue(new Promise<CommitmentList>((r) => (resolve = r)));
  mount(LIST);
  const wed = screen.getAllByRole("checkbox")[2] as HTMLInputElement;
  fireEvent.click(wed);
  await waitFor(() => expect(wed.checked).toBe(true));
  expect(post).toHaveBeenCalledWith("/api/commitments/cmt_1/check", { day: "2026-06-17", done: true });
  resolve({ ...LIST, commitments: [one({ checked: ["2026-06-17"], count: 1, reachedOn: "2026-06-17" })] });
  await waitFor(() => expect(screen.getByText("1 of 1 · kept")).toBeTruthy());
});

it("a tick that fails to save is taken back and says so", async () => {
  post.mockRejectedValue(new Error("Tick a day of this week, up to today"));
  mount(LIST);
  const mon = screen.getAllByRole("checkbox")[0] as HTMLInputElement;
  fireEvent.click(mon);
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Tick a day of this week, up to today"));
  expect(mon.checked).toBe(false);
});
