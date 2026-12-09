// @vitest-environment jsdom
/** Switch area: the nested tree of areas and projects, with the current branch open and a search. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scopeTree } from "@/lib/area-scope";
import type { WorkItem } from "@/lib/work";
import { ScopeSheet } from "./ScopeSheet";

afterEach(cleanup);

const item = (id: string, title: string, parentId: string | null, kind = "project") => ({ id, title, parentId, kind, archived: false }) as unknown as WorkItem;
const many = Array.from({ length: 8 }, (_, i) => item(`p_${i}`, `Errand ${i}`, "a_home"));
const items = [
  item("a_church", "Church", null, "area"),
  item("p_sound", "Sound cart", "a_church"),
  item("p_mixer", "Mixer", "p_sound"),
  item("a_home", "Home", null, "area"),
  ...many,
];

const names = () => screen.getAllByTestId("scope-row").map((b) => b.textContent);

describe("ScopeSheet", () => {
  it("opens the current branch, marks the current scope and counts what needs you", () => {
    render(<ScopeSheet tree={scopeTree(items)} currentPath={["a_church", "p_sound"]} needs={new Map([["a_church", 2]])} onPick={vi.fn()} onClose={vi.fn()} />);
    expect(names()).toEqual(["Church2", "Sound cart (project)", "Mixer (project)", "Home"]);
    expect(screen.getByRole("button", { name: /^Sound cart/, current: "page" })).toBeTruthy();
    expect(screen.getByLabelText("2 need you")).toBeTruthy();
  });
  it("shows what is inside an area with its chevron, and picks a scope or Every area", () => {
    const onPick = vi.fn();
    render(<ScopeSheet tree={scopeTree(items)} currentPath={[]} needs={new Map()} onPick={onPick} onClose={vi.fn()} />);
    expect(names()).toEqual(["Church", "Home"]);
    fireEvent.click(screen.getByRole("button", { name: "Show what is inside Church" }));
    expect(names()).toEqual(["Church", "Sound cart (project)", "Home"]);
    fireEvent.click(screen.getByRole("button", { name: /^Sound cart/ }));
    expect(onPick).toHaveBeenLastCalledWith("p_sound");
    fireEvent.click(screen.getByTestId("scope-every"));
    expect(onPick).toHaveBeenLastCalledWith(null);
  });
  it("finds a nested project by name", () => {
    render(<ScopeSheet tree={scopeTree(items)} currentPath={[]} needs={new Map()} onPick={vi.fn()} onClose={vi.fn()} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Find an area or project" }), { target: { value: "mix" } });
    expect(names()).toEqual(["Church › Sound cart › Mixer"]);
  });
});
