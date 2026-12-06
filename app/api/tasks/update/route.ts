import { api } from "@/server/http/api";
import { taskUpdateInput } from "@/lib/tasks";
import { taskCtx, updateTask } from "@/server/tasks";

/** Change a task's title / notes / due / (Skylight chore) assignee; ids carry colons, so they go in the body. */
export const POST = api(async ({ body, user, correlationId }) => updateTask(await taskCtx(user, correlationId), body), {
  cap: ["todos.edit", "skylight.write"],
  body: taskUpdateInput,
});
