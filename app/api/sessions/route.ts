import { z } from "zod";
import { api } from "@/server/http/api";
import { listSessions, sessionsOfTask } from "@/server/sessions/read";
import { inArea } from "@/lib/sessions";

const id = z.string().trim().min(1).max(64);

/**
 * Every session on every runtime (lib/sessions.ts), newest first. `?area=` keeps one area's; `?task=` keeps one
 * task's, with those of the tasks inside it. A task's own state stays task-state's (GET /api/work/items/<id>/task).
 */
export const GET = api(
  ({ user, req }) => {
    const params = req.nextUrl.searchParams;
    const area = params.get("area");
    const task = params.get("task");
    let sessions = inArea(listSessions(user), area === null ? null : id.parse(area));
    if (task !== null) sessions = sessionsOfTask(user, id.parse(task), sessions);
    return { sessions };
  },
  { cap: "work.use" },
);
