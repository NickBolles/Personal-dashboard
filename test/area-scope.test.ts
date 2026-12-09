import { describe, expect, it } from "vitest";
import { flattenScopes, inScope, needsByScope, scopePath, scopeTree, searchScopes } from "@/lib/area-scope";
import type { Session } from "@/lib/sessions";
import type { WorkItem } from "@/lib/work";

const item = (id: string, parentId: string | null, kind = "thread", archived = false) => ({ id, parentId, kind, title: id, archived }) as unknown as WorkItem;

const items = [
  item("a_church", null, "area"),
  item("p_sound", "a_church", "project"),
  item("p_mixer", "p_sound", "project"),
  item("t_pick", "p_mixer"),
  item("a_sub", "a_church", "area"),
  item("p_old", "a_church", "project", true),
  item("a_home", null, "area"),
  item("t_door", "a_home"),
  item("c_loose", null, "conversation"),
];

const session = (id: string, over: Partial<Session>): Session => ({ id, state: "running", task: null, area: null, ...over }) as Session;

describe("scopeTree", () => {
  it("nests areas and projects as deep as they are filed, and leaves out tasks, chats and archived ones", () => {
    const tree = scopeTree(items);
    expect(tree.map((n) => n.id)).toEqual(["a_church", "a_home"]);
    const church = tree[0]!;
    expect(church.children.map((n) => `${n.id}:${n.kind}`)).toEqual(["p_sound:project", "a_sub:area"]);
    expect(church.children[0]!.children.map((n) => `${n.id}@${n.depth}`)).toEqual(["p_mixer@2"]);
    expect(flattenScopes(tree).map((n) => n.id)).toEqual(["a_church", "p_sound", "p_mixer", "a_sub", "a_home"]);
  });
});

describe("scopePath", () => {
  it("runs from the area down to the project a task stands in", () => {
    expect(scopePath(items, "t_pick").map((n) => n.id)).toEqual(["a_church", "p_sound", "p_mixer"]);
    expect(scopePath(items, "t_door").map((n) => n.id)).toEqual(["a_home"]);
    expect(scopePath(items, "a_church").map((n) => n.id)).toEqual(["a_church"]);
  });
  it("is empty off a node or for an unknown one", () => {
    expect(scopePath(items, null)).toEqual([]);
    expect(scopePath(items, "nope")).toEqual([]);
  });
});

describe("inScope and needsByScope", () => {
  const sessions = [
    session("R-1", { task: { id: "t_pick", title: "" }, area: { id: "a_church", title: "" }, state: "needs_input" }),
    session("R-2", { task: { id: "t_door", title: "" }, area: { id: "a_home", title: "" }, state: "your_turn" }),
    session("R-3", { task: null, area: { id: "a_church", title: "" } }),
  ];
  it("keeps the sessions under a project, or started on the area itself", () => {
    expect(inScope(sessions, items, "p_sound").map((s) => s.id)).toEqual(["R-1"]);
    expect(inScope(sessions, items, "a_church").map((s) => s.id)).toEqual(["R-1", "R-3"]);
    expect(inScope(sessions, items, null)).toHaveLength(3);
  });
  it("counts what needs you on every scope above it", () => {
    const n = needsByScope(sessions, items);
    expect([n.get("p_mixer"), n.get("p_sound"), n.get("a_church"), n.get("a_home"), n.get("a_sub")]).toEqual([1, 1, 1, 1, undefined]);
  });
});

describe("searchScopes", () => {
  it("finds nested projects with their path", () => {
    expect(searchScopes(scopeTree(items), "MIX")).toEqual([expect.objectContaining({ path: "a_church › p_sound › p_mixer" })]);
    expect(searchScopes(scopeTree(items), " ")).toEqual([]);
  });
});
