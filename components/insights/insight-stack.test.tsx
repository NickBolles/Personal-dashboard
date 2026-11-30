// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { InsightView } from "@/lib/insights";
import type { InsightActions } from "./useInsights";
import { InsightStack, SWIPE_PX } from "./InsightsView";

// jsdom has no PointerEvent: without it clientX and pointerId never reach the handlers.
if (typeof window !== "undefined" && !("PointerEvent" in window)) {
  class PointerEventShim extends MouseEvent {
    pointerId: number;
    pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.pointerType = init.pointerType ?? "touch";
    }
  }
  Object.defineProperty(window, "PointerEvent", { configurable: true, value: PointerEventShim });
}

afterEach(cleanup);

const insight = (over: Partial<InsightView> = {}): InsightView => ({
  id: "ins_1",
  kind: "idea",
  title: "Batch the errands",
  body: "Three trips this week went the same way.",
  steps: ["Make one list", "Go Saturday morning", "Ask Sam to come"],
  status: "open",
  date: "2026-06-17",
  briefId: "b",
  blockId: "x",
  acted: [],
  createdAt: "2026-06-17T12:00:00Z",
  ...over,
});

function setup(list: InsightView[] = [insight(), insight({ id: "ins_2", kind: "noticed", title: "Mornings are clear", steps: [] })]) {
  const decide = vi.fn(async () => null);
  const actions = { decide } as unknown as InsightActions;
  render(<InsightStack insights={list} actions={actions} />);
  return { decide, card: screen.getByRole("article", { name: "Idea: Batch the errands" }) };
}

const drag = (el: HTMLElement, dx: number) => {
  fireEvent.pointerDown(el, { clientX: 200, clientY: 100, pointerId: 7 });
  fireEvent.pointerMove(el, { clientX: 200 + dx, clientY: 100, pointerId: 7 });
  fireEvent.pointerUp(el, { clientX: 200 + dx, clientY: 100, pointerId: 7 });
};

it("shows the top card with its count", () => {
  setup();
  expect(screen.getByText("1 of 2")).toBeTruthy();
  expect(screen.queryByText("Mornings are clear")).toBeNull();
});

it("dragging left past the threshold archives, right puts it off, a short drag springs back", () => {
  const { decide, card } = setup();
  drag(card, -(SWIPE_PX - 10));
  expect(decide).not.toHaveBeenCalled();
  drag(card, -SWIPE_PX - 5);
  expect(decide).toHaveBeenLastCalledWith(expect.objectContaining({ id: "ins_1" }), "archive");
  drag(card, SWIPE_PX + 5);
  expect(decide).toHaveBeenLastCalledWith(expect.objectContaining({ id: "ins_1" }), "later");
});

it("the buttons and the arrow keys do the same", () => {
  const { decide, card } = setup();
  fireEvent.click(screen.getByRole("button", { name: "Archive" }));
  expect(decide).toHaveBeenLastCalledWith(expect.anything(), "archive");
  fireEvent.click(screen.getByRole("button", { name: "Later" }));
  expect(decide).toHaveBeenLastCalledWith(expect.anything(), "later");
  fireEvent.keyDown(card, { key: "ArrowLeft" });
  expect(decide).toHaveBeenLastCalledWith(expect.anything(), "archive");
  fireEvent.keyDown(card, { key: "ArrowRight" });
  expect(decide).toHaveBeenLastCalledWith(expect.anything(), "later");
  expect(decide).toHaveBeenCalledTimes(4);
});

it("picking two steps adds those two to Ready", () => {
  const { decide } = setup();
  const add = screen.getByRole("button", { name: "Add to Ready" }) as HTMLButtonElement;
  expect(add.disabled).toBe(true);
  fireEvent.click(screen.getByLabelText("Ask Sam to come"));
  fireEvent.click(screen.getByLabelText("Make one list"));
  fireEvent.click(screen.getByRole("button", { name: "Add 2 to Ready" }));
  expect(decide).toHaveBeenLastCalledWith(expect.objectContaining({ id: "ins_1" }), "act", [0, 2]);
});

it("says so when nothing is waiting", () => {
  render(<InsightStack insights={[]} actions={{ decide: vi.fn() } as unknown as InsightActions} />);
  expect(screen.getByText("All caught up")).toBeTruthy();
});
