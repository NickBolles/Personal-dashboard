import { describe, expect, it } from "vitest";
import { filterGroups, isTaskFilter, viewOfFilter } from "@/lib/task-filter";
import type { TaskGroup, TaskRow } from "@/lib/task-list";

const row = (id: string, state: TaskRow["state"], extra: Partial<TaskRow> = {}) => ({ id, title: id, state, project: false, ...extra }) as TaskRow;
const groups = (): TaskGroup[] => [
  {
    id: "home",
    title: "Home",
    needs: 1,
    rows: [
      row("desk", "needs"),
      row("lumber", "stalled"),
      row("garage", "idle", { project: true, children: [row("shelf", "working"), row("paint", "idle")] }),
      row("deep", "idle", { project: true, rollup: { total: 3, done: 0, needs: 1, failed: 0, stalled: 0, working: 0, review: 0 } }),
    ],
  },
  { id: "work", title: "Work", needs: 0, rows: [row("smoke", "failed"), row("theme", "review")] },
];
const ids = (gs: TaskGroup[]) => gs.map((g) => [g.id, g.rows.map((r) => [r.id, (r.children ?? []).map((c) => c.id)])]);

describe("task filters", () => {
  it("reads the right list for each filter", () => {
    expect(viewOfFilter("flight")).toBe("flight");
    expect(viewOfFilter("done")).toBe("done");
    expect(["needs", "working", "stuck", "all"].map((f) => viewOfFilter(f as never))).toEqual(["all", "all", "all", "all"]);
    expect(isTaskFilter("stuck")).toBe(true);
    expect(isTaskFilter("bogus")).toBe(false);
    expect(isTaskFilter(null)).toBe(false);
  });

  it("Open, In flight and Done pass the server's groups through", () => {
    expect(ids(filterGroups(groups(), "all"))).toEqual(ids(groups()));
  });

  it("Needs you keeps matching tasks, and a project while something inside it matches", () => {
    const out = filterGroups(groups(), "needs");
    expect(ids(out)).toEqual([
      [
        "home",
        [
          ["desk", []],
          ["deep", []],
        ],
      ],
    ]);
    expect(out[0]!.needs).toBe(2);
  });

  it("Working keeps a project cut to the working task inside it", () => {
    expect(ids(filterGroups(groups(), "working"))).toEqual([["home", [["garage", ["shelf"]]]]]);
  });

  it("Stuck means stalled or failed, across channels", () => {
    expect(ids(filterGroups(groups(), "stuck"))).toEqual([
      ["home", [["lumber", []]]],
      ["work", [["smoke", []]]],
    ]);
  });
});
