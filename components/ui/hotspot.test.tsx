// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Hotspot } from "./Hotspot";

// jsdom has no PointerEvent: without it pointerType never reaches the handlers.
if (typeof window !== "undefined" && !("PointerEvent" in window)) {
  class PointerEventShim extends MouseEvent {
    pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerType = init.pointerType ?? "mouse";
    }
  }
  Object.defineProperty(window, "PointerEvent", { configurable: true, value: PointerEventShim });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const Marks = () => (
  <div>
    <Hotspot label="Done: Fix the gate" details={<a href="/areas?item=1">Open the task</a>} />
    <Hotspot label="Decision: Which venue?" details={<p>You chose: the park</p>} />
    <button type="button">Elsewhere</button>
  </div>
);
// jsdom has no top layer: an unopened popover counts as hidden, so look past that.
const card = () => screen.queryByRole("dialog", { hidden: true });

it("opens on mouse hover and closes when the pointer leaves", () => {
  vi.useFakeTimers();
  render(<Marks />);
  const mark = screen.getByRole("button", { name: "Done: Fix the gate" });
  fireEvent.pointerEnter(mark, { pointerType: "mouse" });
  expect(card()).toHaveProperty("textContent", "Open the task");
  expect(mark.getAttribute("aria-expanded")).toBe("true");
  fireEvent.pointerLeave(mark, { pointerType: "mouse" });
  act(() => vi.advanceTimersByTime(500));
  expect(card()).toBeNull();
});

it("a touch does not open on hover; a tap pins it until a tap outside", () => {
  render(<Marks />);
  const mark = screen.getByRole("button", { name: "Done: Fix the gate" });
  fireEvent.pointerEnter(mark, { pointerType: "touch" });
  expect(card()).toBeNull();
  fireEvent.click(mark);
  expect(card()).not.toBeNull();
  fireEvent.pointerLeave(mark, { pointerType: "mouse" });
  expect(card()).not.toBeNull();
  fireEvent.pointerDown(screen.getByRole("button", { name: "Elsewhere" }));
  expect(card()).toBeNull();
});

it("opens on keyboard focus, Escape closes it and keeps focus on the mark", () => {
  render(<Marks />);
  const mark = screen.getByRole("button", { name: "Done: Fix the gate" });
  // jsdom never matches :focus-visible; a real Tab does.
  const matches = Element.prototype.matches;
  vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, sel: string) {
    return sel === ":focus-visible" ? true : matches.call(this, sel);
  });
  act(() => mark.focus());
  expect(card()).not.toBeNull();
  fireEvent.keyDown(mark, { key: "Escape" });
  expect(card()).toBeNull();
  expect(document.activeElement).toBe(mark);
});

it("keeps one open at a time", () => {
  render(<Marks />);
  fireEvent.click(screen.getByRole("button", { name: "Done: Fix the gate" }));
  fireEvent.click(screen.getByRole("button", { name: "Decision: Which venue?" }));
  expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
  expect(card()).toHaveProperty("textContent", "You chose: the park");
});

it("puts the details right after the mark, so Tab reaches a link in them", () => {
  render(<Marks />);
  const mark = screen.getByRole("button", { name: "Done: Fix the gate" });
  fireEvent.click(mark);
  expect(mark.nextElementSibling).toBe(card());
  expect(mark.getAttribute("aria-controls")).toBe(card()!.id);
});
