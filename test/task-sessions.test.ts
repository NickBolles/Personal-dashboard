import { describe, expect, it } from "vitest";
import { orderTaskSessions } from "@/components/sessions/TaskSessions";
import type { Session } from "@/lib/sessions";

const s = (id: string, state: Session["state"], updatedAt: string) => ({ id, state, updatedAt }) as Session;

describe("orderTaskSessions: a task's Sessions section", () => {
  it("puts what needs you first, then running, paused and ended, newest first within each", () => {
    const list = [
      s("ended-new", "ended", "2026-12-04T10:00:00Z"),
      s("run-old", "running", "2026-12-04T08:00:00Z"),
      s("turn", "your_turn", "2026-12-04T07:00:00Z"),
      s("paused", "paused", "2026-12-04T11:00:00Z"),
      s("run-new", "running", "2026-12-04T09:00:00Z"),
      s("needs", "needs_input", "2026-12-04T09:30:00Z"),
    ];
    expect(orderTaskSessions(list).map((x) => x.id)).toEqual(["needs", "turn", "run-new", "run-old", "paused", "ended-new"]);
  });
});
