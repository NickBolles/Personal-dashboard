"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/client/api";
import type { Artifact } from "@/lib/artifacts";
import type { Session, SessionState } from "@/lib/sessions";
import { SESSIONS_KEY } from "./useSessions";
import { SessionRow } from "./SessionList";

/** What needs you first, then what runs, what is paused, and what ended, newest first within each. */
const RANK: Record<SessionState, number> = { needs_input: 0, your_turn: 0, running: 1, paused: 2, ended: 3 };

export function orderTaskSessions(list: readonly Session[]): Session[] {
  return [...list].sort((a, b) => RANK[a.state] - RANK[b.state] || b.updatedAt.localeCompare(a.updatedAt));
}

/** The sessions working on one task and the tasks inside it (GET /api/sessions?task=). */
export function useTaskSessions(taskId: string) {
  return useQuery({
    queryKey: [...SESSIONS_KEY, "task", taskId],
    queryFn: ({ signal }) => api.get<{ sessions: Session[] }>(`/api/sessions?task=${encodeURIComponent(taskId)}`, signal),
    select: (r) => orderTaskSessions(r.sessions),
    refetchInterval: 15_000,
  });
}

/** What was made for this task, from the artifact registry (GET /api/artifacts?task=). */
export function useTaskArtifacts(taskId: string, enabled = true) {
  return useQuery({
    enabled,
    queryKey: ["artifacts", "task", taskId],
    queryFn: ({ signal }) => api.get<{ artifacts: Artifact[] }>(`/api/artifacts?task=${encodeURIComponent(taskId)}`, signal),
    select: (r) => r.artifacts,
  });
}

/**
 * A task's Sessions: every agent session on it, on any runtime, each opening its session view. Hidden when none.
 * `skip`: the R-n the page already lists as runs of its own (a task's Agents and sub-tasks), so no run is drawn twice
 * under two names; what is left is the chats in flight and the sessions of the tasks inside it.
 */
export function TaskSessions({ taskId, skip = [] }: { taskId: string; skip?: readonly string[] }) {
  const q = useTaskSessions(taskId);
  const list = (q.data ?? []).filter((s) => !s.ref || !skip.includes(s.ref));
  if (!list.length) return null;
  return (
    <section className="ip-sec" aria-labelledby="ip-sessions-h" data-testid="task-sessions">
      <h3 id="ip-sessions-h" className="ip-label">
        Sessions <span className="ip-count">· {list.length}</span>
      </h3>
      <div className="ses-list">
        {list.map((s) => (
          <SessionRow key={s.id} session={s} />
        ))}
      </div>
    </section>
  );
}
