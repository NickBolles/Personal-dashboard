import { api } from "@/server/http/api";
import { taskUndoInput } from "@/lib/tasks";
import { taskCtx, undoTask } from "@/server/tasks";

/** Undo a task write by the undoId it returned. */
export const POST = api(async ({ body, user, correlationId }) => undoTask(await taskCtx(user, correlationId), body.undoId), {
  cap: ["todos.edit", "skylight.write"],
  body: taskUndoInput,
});
