# Household tasks: one layer over Skylight, Home Assistant and Atlas to-dos

Agents (and the owner API) read and change household to-dos and chores through one layer, `server/tasks/**`,
instead of each provider's own API. The agent side is the `jarvis_tasks_*` MCP tools (docs/agent-tools.md).

## Why

Before this, an agent asked to "tick off the dishwasher chore" or "add milk to the list" had no Atlas tool for it:
the MCP server only exposed work items. Agents fell back to the Hermes `skylight-calendar-api` skill (its own OAuth
login, bypassing Atlas' 12/min write limiter, completion-body rules, audit and Undo) or gave up; Home Assistant to-do
lists other than the one Todos entity, and Google Tasks behind Home Assistant, weren't reachable at all.

## Providers

| Provider         | Lists                                                                                           | Read                                                                                        | Writes                                                                                                                                                                            |
| ---------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `skylight`       | `skylight:chores` + one per Skylight list (`skylight:<listId>`)                                 | the Skylight source snapshot, refreshed first when older than 5 min (one refresh at a time) | chores: complete / reopen (occurrence), move a one-off chore's date, reassign a one-off chore; lists: add, check, uncheck. Same ops as the Skylight page (`performSkylightWrite`) |
| `home_assistant` | every `todo.*` entity (Shopping List, Local To-do, CalDAV, **Google Tasks via Home Assistant**) | `todo.get_items`, cached 30 s (lists 60 s), refreshed on every write                        | `todo.add_item` / `todo.update_item` (rename, description, due date or date-time, status) with a readback; capabilities from the entity's `supported_features`                    |
| `atlas`          | `atlas:todos` (only while Atlas is the canonical to-do list)                                    | `local_todos`                                                                               | create, edit, complete / reopen                                                                                                                                                   |

Direct Google Tasks (OAuth) is not a provider here: production has no Google client. Set up Home Assistant's Google
Tasks integration and its lists appear as `home_assistant:todo.<list>`.

Nothing here **deletes**. Removing a task is done in the provider's app (or proposed to the owner).

## Ids and capabilities

- Task ids are `<provider>:<listId>:<itemId>`, list ids `<provider>:<listId>` (`lib/tasks.ts parseTaskId`; the item
  part may contain colons). Skylight recurring occurrences keep their `<series>-YYYY-MM-DD[-HHMM]` id.
- Every list carries `capabilities` {create, rename, notes, due, dueTime, assign, complete, uncomplete, undo} and a
  `readOnlyReason` when writes are off (Skylight writes toggle, Hermes mode, missing permission). A write the list
  can't do answers `unsupported` / `read_only`.

## Writes: confirmed, audited, undoable, rate limited

- Skylight: the existing path (12 writes/min per person, serialized with a 250 ms gap, series id in the completions
  path and the occurrence in the body, no `category_id` for an assigned chore), a `skylight_writes` row with the
  inverse, `skylight.write` audit. Undo id `skylight:<writeId>` (24 h), the same Undo the Skylight page uses.
- Home Assistant / Atlas: 20 writes/min per person, a `task_writes` row (migration `0055_task_writes`) with the
  inverse op, `tasks.write` audit (op + target, never the title). Undo id `task:<id>`: 24 h for the owner's writes,
  7 days for agent writes. Undo of a create removes the item (Atlas: only while untouched, else marks it done).
- Agent writes run inside `withVia("agent:<profile>")`: rows and audit carry `agent:<profile>`, and an agent can only
  undo its own writes (`not_yours`). Writes are off while the profile's scheduled run is active (`SCHEDULED_GUARDED`).

## Surfaces

- MCP: `jarvis_tasks_list_lists`, `jarvis_tasks_search` (`todos.read`); `jarvis_tasks_create`, `jarvis_tasks_update`,
  `jarvis_tasks_complete`, `jarvis_tasks_undo` (`todos.write`). Both scopes are opt-in per token (Settings → Agents →
  Agent access → ⋯ → Edit scopes…); `todos.read` maps to `todos.view` + `skylight.view`, `todos.write` adds
  `todos.edit` + `skylight.write` (∩ the owner's own). Start a new chat after adding a scope.
- Filed chats on a profile with these scopes get one line in their Atlas preamble pointing at the tools.
- Owner API: `GET /api/tasks` (search), `GET /api/tasks/lists`, `POST /api/tasks` (create),
  `POST /api/tasks/update`, `POST /api/tasks/complete`, `POST /api/tasks/undo`.
- Palette: open Skylight list items are searchable (cached snapshot; they were never Home cards before).

## Code map

`lib/tasks.ts` (ids, capabilities, schemas, matching) · `server/tasks/index.ts` (service) · `server/tasks/{skylight,home-assistant,atlas}.ts`
(providers) · `server/tasks/writes.ts` (task_writes, limiter, undo) · `server/agent-access/todo-tools.ts` (MCP) ·
`app/api/tasks/**` · tests `test/household-tasks.test.ts`, `e2e/tasks-mcp.spec.ts`.
