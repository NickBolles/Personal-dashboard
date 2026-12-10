import { describe, expect, it } from "vitest";
import type { RunEvent } from "@/lib/cw-runs";
import type { ItemWorkRow } from "@/lib/item-page";
import type { Session } from "@/lib/sessions";
import { doingSession, doingSteps, DOING_SHOWN, nextTone, taskReport } from "@/lib/task-overview";

const runRow = (key: string, over: { title?: string; summary?: string | null; updatedAt?: string; state?: ItemWorkRow["state"]; ref?: string }): ItemWorkRow =>
  ({
    kind: "run",
    key,
    state: over.state ?? "done",
    title: over.title ?? "Run",
    note: "",
    at: over.updatedAt ?? null,
    refId: over.ref ?? null,
    decision: null,
    run: {
      id: key,
      title: over.title ?? "Run",
      profile: "",
      state: "done",
      summary: over.summary ?? null,
      prUrl: null,
      startedAt: "",
      updatedAt: over.updatedAt ?? "",
    },
  }) as ItemWorkRow;

const reportRow = (key: string, over: { title?: string; bodyMd?: string; summary?: string; createdAt?: string; supersededBy?: string | null }): ItemWorkRow =>
  ({
    kind: "report",
    key,
    state: "done",
    title: over.title ?? "Report",
    note: "",
    at: over.createdAt ?? null,
    report: {
      id: key,
      title: over.title ?? "Report",
      bodyMd: over.bodyMd ?? "",
      summary: over.summary ?? "",
      createdAt: over.createdAt ?? "",
      supersededBy: over.supersededBy ?? null,
      archivedAt: null,
    },
  }) as unknown as ItemWorkRow;

const session = (over: Partial<Session>): Session =>
  ({ id: "R-1", source: "run", ref: "R-1", state: "running", updatedAt: "2026-12-09T10:00:00Z", runtime: "Claude", where: null, ...over }) as Session;

const event = (id: string, at: string, summary: string, type: RunEvent["type"] = "progress"): RunEvent => ({
  id,
  runId: "r",
  runRef: "R-1",
  type,
  summary,
  payload: {},
  via: null,
  at,
});

describe("nextTone", () => {
  const base = { needsOwner: false, trouble: false, rows: [], closed: false };
  it("tints by what the task needs first", () => {
    expect(nextTone(base)).toBeNull();
    expect(nextTone({ ...base, rows: [{ state: "working" }] })).toBe("working");
    expect(nextTone({ ...base, needsOwner: true, rows: [{ state: "working" }] })).toBe("needs");
    expect(nextTone({ ...base, needsOwner: true, trouble: true })).toBe("failed");
    expect(nextTone({ ...base, closed: true, needsOwner: true })).toBe("done");
  });
});

describe("taskReport", () => {
  it("is the newest report or run summary", () => {
    const r = taskReport([
      runRow("run:a", { summary: "Compared five mixers", updatedAt: "2026-12-09T09:00:00Z", ref: "R-3" }),
      reportRow("report:b", { title: "Research", bodyMd: "## Findings", createdAt: "2026-12-09T08:00:00Z" }),
    ]);
    expect(r).toMatchObject({ key: "run:a", body: "Compared five mixers", ref: "R-3", reportId: null });
  });
  it("skips placeholders, summaries that repeat the title, and superseded reports", () => {
    expect(
      taskReport([
        runRow("run:a", { title: "Fix login", summary: "fix  login", updatedAt: "2026-12-09T09:00:00Z" }),
        runRow("run:b", { summary: "(no summary — status=done)", updatedAt: "2026-12-09T09:30:00Z" }),
        reportRow("report:c", { bodyMd: "old", createdAt: "2026-12-09T10:00:00Z", supersededBy: "x" }),
      ]),
    ).toBeNull();
  });
  it("keeps an AI report's markdown and id so it opens in full", () => {
    const r = taskReport([reportRow("report:c", { title: "Plan", bodyMd: "- one\n- two", summary: "short", createdAt: "2026-12-09T10:00:00Z" })]);
    expect(r).toMatchObject({ title: "Plan", body: "- one\n- two", reportId: "report:c", ref: null });
  });
});

describe("doingSession", () => {
  it("follows a live run, the one that needs you first", () => {
    const pick = doingSession([
      session({ id: "R-1", ref: "R-1", state: "running" }),
      session({ id: "R-2", ref: "R-2", state: "needs_input" }),
      session({ id: "R-3", ref: "R-3", state: "ended" }),
      session({ id: "chat-x", source: "chat", ref: null, state: "running" }),
    ]);
    expect(pick?.id).toBe("R-2");
    expect(doingSession([session({ state: "ended" })])).toBeNull();
  });
});

describe("doingSteps", () => {
  const events = [
    event("1", "2026-12-09T10:00:00Z", "Read the issue"),
    event("2", "2026-12-09T10:01:00Z", "", "progress"),
    event("3", "2026-12-09T10:02:00Z", "Started", "started"),
    event("4", "2026-12-09T10:03:00Z", "Wrote the fix"),
    event("5", "2026-12-09T10:04:00Z", "Running the tests"),
  ];
  it("ticks earlier steps and spins the latest while it runs", () => {
    expect(doingSteps(events, { state: "running" }).map((s) => `${s.mark}:${s.text}`)).toEqual([
      "done:Read the issue",
      "done:Wrote the fix",
      "now:Running the tests",
    ]);
  });
  it("shows a waiting mark when the session is not running", () => {
    expect(doingSteps(events, { state: "needs_input" }).at(-1)?.mark).toBe("waiting");
  });
  it("says nothing for a single step and keeps only the latest few", () => {
    expect(doingSteps([events[0]!], { state: "running" })).toEqual([]);
    const many = Array.from({ length: DOING_SHOWN + 3 }, (_, i) => event(`e${i}`, `2026-12-09T10:${String(i).padStart(2, "0")}:00Z`, `Step ${i}`));
    const shown = doingSteps(many, { state: "running" });
    expect(shown).toHaveLength(DOING_SHOWN);
    expect(shown[0]!.text).toBe("Step 3");
  });
});
