import { describe, expect, it } from "vitest";
import type { NextAction } from "@/lib/contracts";
import type { CoordinatorRunRow } from "@/lib/coordinator/runs-view";
import type { DecisionEntry } from "@/lib/decisions";
import { pathDecisions, pickDone, runningNow } from "./home-dash";

const run = (seq: number, state: CoordinatorRunRow["state"], extra: Partial<CoordinatorRunRow> = {}): CoordinatorRunRow =>
  ({
    id: `r${seq}`,
    ref: `R-${seq}`,
    seq,
    itemId: `it${seq}`,
    itemTitle: `Task ${seq}`,
    title: `Run ${seq}`,
    state,
    parentRunId: null,
    ...extra,
  }) as CoordinatorRunRow;

describe("runningNow", () => {
  it("keeps running and waiting top-level runs, waiting first, newest first, each linking to its task", () => {
    const chips = runningNow([
      run(1, "running"),
      run(2, "done"),
      run(3, "waiting"),
      run(4, "running"),
      run(5, "running", { parentRunId: "r4" }),
      run(6, "failed"),
      run(7, "interrupted"),
    ]);
    expect(chips.map((c) => c.ref)).toEqual(["R-3", "R-4", "R-1"]);
    expect(chips[0]).toEqual({ id: "r3", ref: "R-3", title: "Task 3", state: "waiting", href: "/areas?item=it3" });
  });

  it("is empty when nothing runs, and leaves out a run with no task", () => {
    expect(runningNow([run(1, "done"), run(2, "failed")])).toEqual([]);
    expect(runningNow([run(1, "running", { itemId: "" })])).toEqual([]);
  });

  it("falls back to the run's title, then its ref", () => {
    expect(runningNow([run(1, "running", { itemTitle: "" })])[0]!.title).toBe("Run 1");
    expect(runningNow([run(1, "running", { itemTitle: "", title: " " })])[0]!.title).toBe("R-1");
  });
});

const entry = (ref: string, at: string, extra: Partial<DecisionEntry> = {}): DecisionEntry => ({
  key: `item:${ref}`,
  kind: "item",
  title: `About ${ref}`,
  question: `Which for ${ref}?`,
  choices: ["A", "B"],
  href: "/decisions",
  at,
  itemId: `it-${ref}`,
  ref,
  ...extra,
});

describe("pathDecisions", () => {
  it("takes the newest open decisions, as the inbox lists them, and counts the rest; approvals are not answered here", () => {
    const r = pathDecisions([
      entry("D-3", "2026-12-04T10:00:00Z"),
      entry("D-1", "2026-12-03T10:00:00Z"),
      { key: "approval:x", kind: "approval", title: "Approve", question: "Run it?", choices: [], href: "/chat/x", at: "2026-12-01T00:00:00Z" },
      entry("D-2", "2026-12-03T12:00:00Z"),
    ]);
    expect(r.items.map((i) => i.view.ref)).toEqual(["D-3", "D-2"]);
    expect(r.items[0]!.key).toBe("item:D-3");
    expect(r.more).toBe(1);
  });

  it("is empty with nothing to answer", () => {
    expect(pathDecisions([])).toEqual({ items: [], more: 0 });
  });
});

const action = (extra: Partial<NextAction>): NextAction =>
  ({ id: "todos:1", source: "todos", sourceId: "1", title: "Call the plumber", status: "open", href: "/todos", ...extra }) as NextAction;

describe("pickDone", () => {
  const on = { skylightWritable: true, work: true };
  it("completes a to-do through its source", () => {
    expect(pickDone(action({ primaryAction: { kind: "complete", label: "Done" } }), on)).toEqual({ kind: "todo" });
    expect(pickDone(action({ primaryAction: { kind: "open", label: "Open" }, secondaryActions: ["complete"] }), on)).toEqual({ kind: "todo" });
    expect(pickDone(action({ primaryAction: { kind: "open", label: "Open" } }), on)).toBeNull();
  });

  it("completes a Skylight chore only where Skylight takes writes", () => {
    const chore = action({ id: "skylight:c", source: "skylight", skylight: { kind: "chore", choreId: "c" } as NextAction["skylight"] });
    expect(pickDone(chore, on)).toEqual({ kind: "skylight" });
    expect(pickDone(chore, { ...on, skylightWritable: false })).toBeNull();
  });

  it("settles an Atlas task past its target date, but never offers it on validations", () => {
    expect(pickDone(action({ id: "work:target:abc", source: "work", sourceId: "target:abc" }), on)).toEqual({ kind: "work", itemId: "abc" });
    expect(pickDone(action({ id: "work:target:abc", source: "work", sourceId: "target:abc" }), { ...on, work: false })).toBeNull();
    expect(pickDone(action({ id: "work:validation:abc", source: "work", sourceId: "validation:abc" }), on)).toBeNull();
  });

  it("never marks done a safety alert, an approval, or something already closed", () => {
    expect(pickDone(action({ primaryAction: { kind: "complete", label: "Done" }, rank: { tier: "critical" } as NextAction["rank"] }), on)).toBeNull();
    expect(pickDone(action({ source: "hermes", primaryAction: { kind: "complete", label: "Done" } }), on)).toBeNull();
    expect(pickDone(action({ status: "completed", primaryAction: { kind: "complete", label: "Done" } }), on)).toBeNull();
    expect(pickDone(undefined, on)).toBeNull();
  });
});
