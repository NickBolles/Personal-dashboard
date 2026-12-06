import { api } from "@/server/http/api";
import { HttpError } from "@/server/http/errors";
import { taskCreateInput, taskSearchInput } from "@/lib/tasks";
import { createTask, searchTasks, taskCtx } from "@/server/tasks";

/**
 * Unified household tasks (docs/tasks.md): GET searches Skylight, Home Assistant to-do lists and Atlas to-dos
 * (?q, provider, list, includeDone, due, assignee, limit); POST adds one (confirmed by the caller, undoable).
 */
export const GET = api(
  async ({ req, user, correlationId }) => {
    const p = req.nextUrl.searchParams;
    const raw: Record<string, unknown> = {};
    for (const k of ["q", "provider", "list", "due", "assignee"]) if (p.get(k)) raw[k] = p.get(k);
    if (p.get("includeDone")) raw.includeDone = p.get("includeDone") === "true";
    if (p.get("limit")) raw.limit = Number(p.get("limit"));
    const parsed = taskSearchInput.safeParse(raw);
    if (!parsed.success) throw new HttpError(400, "validation", parsed.error.issues[0]?.message ?? "Invalid search");
    return searchTasks(await taskCtx(user, correlationId), parsed.data);
  },
  { cap: ["todos.view", "skylight.view"] },
);

export const POST = api(async ({ body, user, correlationId }) => createTask(await taskCtx(user, correlationId), body), {
  cap: ["todos.edit", "skylight.write"],
  body: taskCreateInput,
});
