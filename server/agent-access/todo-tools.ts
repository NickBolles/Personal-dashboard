import "server-only";
import { z } from "zod";
import { TASK_PROVIDERS, taskCompleteInput, taskCreateInput, taskSearchInput, taskUndoInput, taskUpdateInput } from "@/lib/tasks";
import { createTask, listTaskLists, searchTasks, setTaskDone, taskCtx, undoTask, updateTask } from "@/server/tasks";
import type { ToolDef } from "./tools";

// Local generic helper avoids evaluating the tools.ts registry during its own initialization.
const tool = <S extends z.ZodType>(t: ToolDef<S>) => t as unknown as ToolDef;

const WHERE =
  "Skylight (family chores + Skylight lists), Home Assistant to-do lists (incl. Google Tasks lists when Home Assistant's Google Tasks integration is set up) and Atlas to-dos";

/**
 * Household tasks (to-dos and chores) across providers: docs/tasks.md. Read with `todos.read`, change with
 * `todos.write` (both opt-in per token). Every write goes through the provider's confirmed write path (Skylight:
 * 12/min limiter + completion rules), is audited and returns an undoId; nothing here deletes.
 */
export const TODO_TOOLS: ToolDef[] = [
  tool({
    name: "jarvis_tasks_list_lists",
    description: `List every to-do list and chore list Atlas can reach: ${WHERE}. Each list has an id (<provider>:<listId>), a name, open count and capabilities (create, rename, notes, due, dueTime, assign, complete, uncomplete, undo). Use these ids with jarvis_tasks_search and jarvis_tasks_create. Use this instead of the Skylight API or skill.`,
    scope: "todos.read",
    input: z.object({ provider: z.enum(TASK_PROVIDERS).optional() }).strict(),
    run: async ({ provider }, { agent, correlationId }) => listTaskLists(await taskCtx(agent.user, correlationId), provider),
  }),
  tool({
    name: "jarvis_tasks_search",
    description: `Search or list household tasks across ${WHERE}. Open tasks by default; q matches words in titles/notes/list names; filter by provider, list, due (overdue | today | week | none) or assignee (Skylight chores: mine | up_for_grabs | other). Returns tasks with stable ids (<provider>:<listId>:<itemId>), status, due, assignee, plus per-provider sources {ok, asOf, error} — a provider that fails is reported there, not hidden.`,
    scope: "todos.read",
    input: taskSearchInput,
    run: async (input, { agent, correlationId }) => searchTasks(await taskCtx(agent.user, correlationId), input),
  }),
  tool({
    name: "jarvis_tasks_create",
    description:
      "Add a task to a list (id from jarvis_tasks_list_lists; the list needs capabilities.create — Skylight chores can't be created, Skylight lists take a title only). due is YYYY-MM-DD or an ISO date-time with offset where the list supports a time. Returns {task, undoId}. Only add what the owner asked for; check for an existing open task with jarvis_tasks_search first.",
    scope: "todos.write",
    input: taskCreateInput,
    run: async (input, { agent, correlationId }) => createTask(await taskCtx(agent.user, correlationId), input),
  }),
  tool({
    name: "jarvis_tasks_update",
    description:
      "Change a task's title, notes, due date or (Skylight one-off chores) assignee — a member name, id or \"me\". Only fields the list's capabilities allow; recurring Skylight chores can't be moved or reassigned here. Returns {task, undoId}.",
    scope: "todos.write",
    input: taskUpdateInput,
    run: async (input, { agent, correlationId }) => updateTask(await taskCtx(agent.user, correlationId), input),
  }),
  tool({
    name: "jarvis_tasks_complete",
    description:
      'Mark a task done (done: false reopens it). Skylight recurring chores complete just that occurrence. Returns {task, undoId}; already-done tasks answer "Already done" without writing.',
    scope: "todos.write",
    input: taskCompleteInput,
    run: async ({ id, done }, { agent, correlationId }) => setTaskDone(await taskCtx(agent.user, correlationId), id, done ?? true),
  }),
  tool({
    name: "jarvis_tasks_undo",
    description: "Undo one of YOUR task changes by the undoId a jarvis_tasks_* write returned (Skylight within 24 h, others within 7 days).",
    scope: "todos.write",
    input: taskUndoInput,
    run: async ({ undoId }, { agent, correlationId }) => undoTask(await taskCtx(agent.user, correlationId), undoId),
  }),
];
