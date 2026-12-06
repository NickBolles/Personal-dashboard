import { api } from "@/server/http/api";
import { listTaskLists, taskCtx } from "@/server/tasks";

/** Every reachable to-do / chore list with its capabilities (docs/tasks.md). */
export const GET = api(async ({ user, correlationId }) => listTaskLists(await taskCtx(user, correlationId)), { cap: ["todos.view", "skylight.view"] });
