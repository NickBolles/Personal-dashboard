import { api } from "@/server/http/api";
import { taskCompleteInput } from "@/lib/tasks";
import { setTaskDone, taskCtx } from "@/server/tasks";

/** Check a task off (done: false reopens it). */
export const POST = api(async ({ body, user, correlationId }) => setTaskDone(await taskCtx(user, correlationId), body.id, body.done ?? true), {
  cap: ["todos.edit", "skylight.write"],
  body: taskCompleteInput,
});
