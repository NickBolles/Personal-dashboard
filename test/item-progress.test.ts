/**
 * Step progress on tasks and projects (docs/work.md "Steps"): the pure rule in lib/item-progress.ts, and a task's own
 * plan saved through the store (undoable, refused on areas, read back on the detail and the task list).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { __setTestDatabase } from "@/server/db";
import { claimInstance, createSession, resolveUser } from "@/server/auth";
import * as store from "@/server/work/store";
import { taskList } from "@/server/work/tasks";
import { decidingRun, progressLabel, projectProgress, taskProgress } from "@/lib/item-progress";

const T = (m: number) => `2026-12-12T10:${String(m).padStart(2, "0")}:00.000Z`;

describe("taskProgress (pure)", () => {
  it("reads the task's own plan first", () => {
    const p = taskProgress(
      {
        status: "in_progress",
        steps: [
          { title: "Read the brief", state: "done" },
          { title: "Draft", state: "running" },
          { title: "Review", state: "pending" },
        ],
      },
      [{ state: "running", updatedAt: T(1), steps: [{ title: "Other", state: "pending" }] }],
    );
    expect(p).toMatchObject({ source: "plan", step: 2, total: 3, done: 1, text: "Draft" });
    expect(p!.steps.map((s) => s.seg)).toEqual(["d", "r", "p"]);
    expect(progressLabel(p!)).toBe("Step 2 of 3");
  });
  it("reads a closed task's plan as every step done", () => {
    const p = taskProgress(
      {
        status: "settled",
        steps: [
          { title: "One", state: "pending" },
          { title: "Two", state: "running" },
        ],
      },
      [],
    );
    expect(p).toMatchObject({ done: 2, total: 2 });
    expect(progressLabel(p!)).toBe("All 2 steps done");
  });
  it("falls back to the deciding run's steps, waiting before running before newest", () => {
    const runs = [
      { ref: "R-1", state: "done", updatedAt: T(9), steps: [{ title: "Old", state: "done" as const }] },
      {
        ref: "R-2",
        state: "running",
        updatedAt: T(5),
        steps: [
          { title: "A", state: "done" as const },
          { title: "B", state: "running" as const },
        ],
      },
      { ref: "R-3", state: "running", updatedAt: T(8), parentRunId: "x", steps: [{ title: "Child", state: "running" as const }] },
    ];
    expect(decidingRun(runs)?.ref).toBe("R-2");
    expect(taskProgress({ status: "in_progress" }, runs)).toMatchObject({ source: "run", runRef: "R-2", step: 2, total: 2, text: "B" });
    expect(decidingRun([...runs, { ref: "R-4", state: "waiting", updatedAt: T(0) }])?.ref).toBe("R-4");
  });
  it("is null with no plan and no run steps", () => {
    expect(taskProgress({ status: "captured" }, [])).toBeNull();
    expect(taskProgress({ status: "captured", steps: [] }, [{ state: "running", updatedAt: T(1) }])).toBeNull();
  });
  it("reads a project as one segment per task", () => {
    const p = projectProgress([
      { title: "Done one", state: "done" },
      { title: "Busy", state: "working" },
      { title: "Later", state: "idle" },
      { title: "Broke", state: "failed" },
    ]);
    expect(p).toMatchObject({ source: "tasks", done: 1, total: 4, text: "Busy" });
    expect(p!.steps.map((s) => s.seg)).toEqual(["d", "r", "p", "f"]);
    expect(progressLabel(p!)).toBe("1 of 4 tasks done");
    expect(projectProgress([])).toBeNull();
  });
});

describe("a task's plan (real SQLite)", () => {
  let owner: string;
  const cid = "test-correlation";
  const me = () => resolveUser(new Headers(), createSession(owner).token)!;
  beforeEach(() => {
    __setTestDatabase();
    owner = claimInstance({ setupCode: "TESTCODE", name: "Owner", passcode: "synthetic-pass" });
  });

  it("saves, reads back, logs and undoes the steps", () => {
    const u = me();
    const area = store.createItem(u, { kind: "area", title: "Home" }, cid);
    const task = store.createItem(u, { kind: "thread", title: "Paint the fence", parentId: area.id }, cid);
    const steps = [
      { title: "Buy paint", state: "done" as const },
      { title: "Sand", state: "running" as const },
      { title: "Paint", state: "pending" as const },
    ];
    const out: store.OpOut = {};
    const saved = store.updateItem(u, task.id, { steps }, cid, out);
    expect(saved.steps).toEqual(steps);
    const d = store.getDetail(owner, task.id);
    expect(d.item.steps).toEqual(steps);
    expect(d.progress).toMatchObject({ source: "plan", step: 2, total: 3, text: "Sand" });
    expect(store.stepsChangeText(steps)).toBe("Steps: 1 of 3 done");

    store.undoOp(u, out.op!.id, cid);
    expect(store.getDetail(owner, task.id).item.steps ?? []).toEqual([]);
    expect(store.getDetail(owner, task.id).progress ?? null).toBeNull();
  });

  it("clears with an empty list and refuses steps on an area", () => {
    const u = me();
    const area = store.createItem(u, { kind: "area", title: "Home" }, cid);
    const task = store.createItem(u, { kind: "thread", title: "Fence", parentId: area.id }, cid);
    store.updateItem(u, task.id, { steps: [{ title: "One", state: "pending" }] }, cid);
    store.updateItem(u, task.id, { steps: [] }, cid);
    expect(store.getDetail(owner, task.id).item.steps ?? []).toEqual([]);
    expect(() => store.updateItem(u, area.id, { steps: [{ title: "One", state: "pending" }] }, cid)).toThrow();
  });

  it("puts the plan on the task's row and the tasks on the project's bar", () => {
    const u = me();
    const area = store.createItem(u, { kind: "area", title: "Home" }, cid);
    const project = store.createItem(u, { kind: "project", title: "Fence", parentId: area.id }, cid);
    const paint = store.createItem(u, { kind: "thread", title: "Paint", parentId: project.id }, cid);
    store.createItem(u, { kind: "thread", title: "Gate", parentId: project.id }, cid);
    store.updateItem(
      u,
      paint.id,
      {
        steps: [
          { title: "Sand", state: "done" },
          { title: "Coat", state: "pending" },
        ],
      },
      cid,
    );
    const list = taskList(u, { scope: project.id, view: "all" });
    const row = list.groups.flatMap((g) => g.rows).find((r) => r.id === paint.id);
    expect(row?.progress).toMatchObject({ source: "plan", step: 2, total: 2, text: "Coat" });
    expect(list.project?.progress).toMatchObject({ source: "tasks", total: 2, done: 0 });
  });
});
