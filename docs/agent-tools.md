# Agent tools: scoped agent tokens + Atlas MCP

Atlas exposes the owner's work (areas → projects → items) to a Hermes agent profile through an
MCP server at **`POST /api/mcp`** (streamable HTTP, JSON responses). Access is a **scoped agent
token** the owner mints in **Settings → Agents → Agent access**. The proposal is in
`/opt/data/worktrees/jarvis-cos-in-jarvis-proposal.md` (PR 2).

## Rules (enforced on the server, not in the prompt)

- **Tokens only work on `/api/mcp`.** `resolveUser` never accepts an agent token, so it can't call
  other `/api` routes. `/api/mcp` takes nothing else: no cookies, no proxy identity, no device tokens.
- **The owner, narrowed.** A token acts for the owner who minted it. Its capabilities are its scopes
  ∩ the owner's (`work.use`, plus `hermes.chat` for filing). No scope maps to `finance.*` module capabilities or `admin`.
  If ownership moves or the account is disabled, the token stops working.
- **AI-excluded areas are hidden.** Finance work areas are available like any other area. Areas
  with `aiPolicy: excluded`, including everything under them, are invisible. Credentials/tokens/passwords never go to AI; account/card numbers are masked to last 4. An id there answers
  `not_found`, the same as an id that doesn't exist. Archived items are hidden too.
- **Settle only your own finished work (owner decision D-66).** `jarvis_update_item` refuses
  `settled` (`use_settle`), `abandoned` and `superseded`. An agent settles through `jarvis_settle` or
  `jarvis_run_update` `state: done` + `settle`, and only when every rule in [Settling your own work](#settling-your-own-work)
  holds. No tool archives, moves, splits, merges, deletes, abandons or supersedes, and agents never answer,
  supersede or abandon the owner's decisions. Those (and any refused settle) go through `jarvis_request_change`,
  which only raises a **Needs you** decision ("@profile proposes: archive …") for the owner.
- **Every write is attributed, logged and undoable.** Tools call the normal store functions inside
  `withVia("agent:<profile>")` (`server/work/actor.ts`). That gives:
  - `work_events.via` and `work_ops.via` are set;
  - `work_items.created_via` and `updated_via` are set (an owner edit clears `updated_via`);
  - Activity shows **by @profile**, and items show **created/updated by @profile**;
  - `audit_log` gets `agent.mcp` rows (actor `agent:<profile>`, tool, result; never the arguments or the token).

  Creates record a `create` undo op: undo removes the item if it's untouched, otherwise archives it.
  Edits record the normal `edit` op. Agent ops stay undoable from Activity for **7 days**, not the
  usual 10 minutes.

- **Limits.** 120 calls/min per token. The request body is capped at 64 KB. Every tool input is
  validated by a strict zod schema (titles ≤200 chars, summaries ≤8000, at most 6 choices, …).
  Bad tokens count toward the sign-in throttle (`ip:agent:<ip>`). A browser `Origin` other than
  Atlas' own is refused (DNS-rebinding guard).
- **No outbound fetches.** `jarvis_link` stores https / GitHub URLs without fetching them (no SSRF),
  and `prUrl` must be a GitHub pull-request URL.
- **Kill switch.** Revoke the token in Settings → Agents → Agent access. The next call gets 401.

## Scopes

| Scope                | Lets the agent                                                                                                                                                                                 |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `work.read`          | `jarvis_tree`, `jarvis_search`, `jarvis_get_item`, `jarvis_list_decisions`, `jarvis_updates`, `jarvis_wait_for_update`, `jarvis_task_status` (docs/duet.md)                                    |
| `work.write`         | `jarvis_create_item`, `jarvis_update_item`, `jarvis_settle`, `jarvis_add_note`, `jarvis_link`, `jarvis_add_quick_action`                                                                       |
| `decisions.write`    | `jarvis_raise_decision`, `jarvis_supersede_decision`, `jarvis_request_change`, `jarvis_propose_device_change`, `jarvis_suggest`                                                                |
| `runs.write`         | `jarvis_run_start`, `jarvis_run_update`, `jarvis_run_event`, `jarvis_read_subagent_log`, `jarvis_ask_requester`                                                                                |
| `conversations.file` | `jarvis_file_conversation` (also needs a route for the profile in Settings → Agents)                                                                                                           |
| `tasks.run`          | `jarvis_start_task`, `jarvis_steer_task`, `jarvis_hand_off`, `jarvis_answer_question` (not a default scope: the owner opts a token in)                                                         |
| `todos.read`         | `jarvis_tasks_list_lists`, `jarvis_tasks_search`: household to-dos and chores across Skylight, Home Assistant to-do lists (incl. Google Tasks via HA) and Atlas to-dos (opt-in, docs/tasks.md) |
| `todos.write`        | `jarvis_tasks_create`, `jarvis_tasks_update`, `jarvis_tasks_complete`, `jarvis_tasks_undo` (opt-in; audited, undoable, never deletes)                                                          |

`tools/list` returns only the tools the token's scopes allow.

**Changing scopes later (same token).** Settings → Agents → Agent access → the token's ⋯ → **Edit scopes…** →
tick/untick → **Review change** (shows what is added/removed; `tasks.run` is flagged because it spends model
budget) → **Save scopes**. API: `PATCH /api/settings/agents/tokens/<id>` `{ "scopes": [...] }` (owner session,
admin; unknown scopes 400, revoked token 409; audited as `agent_token.scopes` with the before/after diff). The
secret is not rotated, so the profile's config is untouched. Atlas reads scopes from the database on every MCP
request (no cache), so the next `tools/call` is allowed or refused under the new scopes at once. The server is
stateless and advertises `listChanged: false`, so an already-open Hermes session keeps the tool list it loaded:
start a new chat (or `/reload-mcp` in the Hermes CLI) for new tools to appear.

`jarvis_add_quick_action` (scope `work.write`) accepts `{label, prompt, scope?}`
(label ≤60, prompt ≤2000; scope `global`, `area:<id>` or `page:<path>`). It only
creates a `proposed` quick action attributed to `agent:<profile>` through
`withVia` and the work-op Undo stack. It returns
`{proposed:true, id, note:"The owner must tap Add"}`. AI-excluded area
scopes are refused; Finance area and page scopes are allowed. Only the owner-facing API can
accept (optionally with edits) or dismiss it. Accepting never sends a prompt;
tapping a saved chip only fills the composer. The owner still taps Send.

## Tools

| Tool                        | Params                                                                                                                                                                                                            | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `jarvis_tree`               | `areaId?`, `depth? 1–4`, `includeClosed?`                                                                                                                                                                         | areas → projects → items: status, next action, assignee, open decision (≤400 nodes)                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `jarvis_search`             | `q`                                                                                                                                                                                                               | title / next action / summary words, ≤25 hits with path                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `jarvis_get_item`           | `id`                                                                                                                                                                                                              | fields, summary, children, links, decision, agent runs, last 10 activity rows                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `jarvis_create_item`        | `parentId`, `title`, `kind? project\|thread\|investigation\|note`, `summary?`, `nextAction?`, `assignee?`                                                                                                         | no areas; returns `undoOpId`, and `href` (the task chat) for anything that can have a chat                                                                                                                                                                                                                                                                                                                                                                                                          |
| `jarvis_update_item`        | `id`, `title?`, `summary?`, `nextAction?`, `status?`, `reason?`, `assignee?`, `tags?`, `startDate?`, `targetDate?`                                                                                                | partial; settle/abandon/supersede refused                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `jarvis_add_note`           | `itemId`, `title`, `body?`                                                                                                                                                                                        | a note child item                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `jarvis_link`               | `itemId`, `url`, `title?`, `kind? pr\|issue\|url`                                                                                                                                                                 | GitHub PR/issue or https URL (e.g. an artifacts board)                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `jarvis_add_quick_action`   | `label`, `prompt`, `scope?`                                                                                                                                                                                       | Proposed saved prompt only; the owner must tap Add. Never sends or activates.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `jarvis_raise_decision`     | `itemId`, `question`, `choices?` (≤6), `recommended?`, `risk?[]`, `pack?`, `defaultChoice?`+`expiresAt?`, `runId?`, `supersedes?`                                                                                 | a stable **D-n** card in Needs you (returns `ref`); several open per item; defaults only without risk flags                                                                                                                                                                                                                                                                                                                                                                                         |
| `jarvis_supersede_decision` | `ref`, `reason`, `replacement?`                                                                                                                                                                                   | only decisions this agent raised; superseded by the new D-n or withdrawn                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `jarvis_settle`             | `itemId`, `runId?` (id or R-n), `summary` (≥10 chars), `evidence {prUrl?, verification?, note?}` (at least one)                                                                                                   | D-66: settles an item your own run is on when the work is verifiably complete; refused codes in [Settling your own work](#settling-your-own-work); returns `{itemId, status, from, runRef, undoOpId}`                                                                                                                                                                                                                                                                                               |
| `jarvis_request_change`     | `itemId`, `op settle\|archive\|move\|split\|merge\|delete\|abandon\|supersede`, `reason`, `targetId?`                                                                                                             | proposal only; nothing changes. Use it for any settle you are refused                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `jarvis_list_decisions`     | `state?` (open default, answered, defaulted, superseded, deferred, withdrawn, all), `since?`, `itemId?`                                                                                                           | D-n decisions with state and `answeredChoice`; read answers here instead of re-asking                                                                                                                                                                                                                                                                                                                                                                                                               |
| `jarvis_file_conversation`  | `sessionId`, `itemId`                                                                                                                                                                                             | adopts the agent's own session (on the token's profile) and files it; Bot Chat / hidden / sub-agent sessions refused                                                                                                                                                                                                                                                                                                                                                                                |
| `jarvis_run_start`          | `itemId`, `title`, `hermesSessionId?`, `delegationId?`, `transcriptPath?`, `parentRunId?`                                                                                                                         | Returns `{runId, ref: "R-n", existing?}`; parent accepts an owner's id or R-n; idempotent per profile/delegationId; records `started` once                                                                                                                                                                                                                                                                                                                                                          |
| `jarvis_run_update`         | `runId` (id or R-n), `state running\|waiting\|done\|failed\|interrupted`, `summary?`, `prUrl?`, `hermesSessionId?`, `transcriptPath?`, `children?`, `pipeline?`, `lock?`, `steps?`, `settle? {summary, evidence}` | Own profile only; heartbeat; returns `{runId, ref, state}`. Children ≤20 replace the list; `lock: null` clears. Interrupted is nonterminal, sets interruptedAt; other states clear it. State transitions record lifecycle events once; done/failed also posts to Activity. With `state: done` + `settle` it then settles the run's item under the jarvis_settle rules (the run's `prUrl` counts as evidence); a refused settle leaves the run done and returns `settle: {ok: false, code, message}` |
| `jarvis_run_event`          | `runId` (id or R-n), `type`, `summary` (≤300), `moment?` (`found`/`made`/`blocked`/`handed_off`: with `progress`, one line ≤140), `payload?` (record, serialized UTF-8 ≤4 KB)                                     | Own profile only; heartbeat; returns `{eventId, runRef}`. Types: `progress`, `notice`, `lock.acquired`, `lock.released`, `ci`, `release.staged`, `release.live`. Lifecycle types are forbidden                                                                                                                                                                                                                                                                                                      |
| `jarvis_read_subagent_log`  | `path?` (the run's `transcriptPath`) or `delegationId` + `task` (0–63), `tail?` (bytes, default 64 KB, ≤256 KB)                                                                                                   | Own profile only, read-only: the tail of one of your sub-agents' live transcripts (`…/cache/delegation/live/<deleg_id>/task-<n>.log`), credentials masked. Returns `{profile, delegationId, task, size, bytes, truncated, modifiedAt, masked, text}`; `not_found` when the log is gone or another profile's                                                                                                                                                                                         |

**Steps (live task progress).** `jarvis_run_start` and `jarvis_run_update` take `steps?` (≤20 `{title ≤120, state pending|running|done|skipped|failed}`, replacing the plan), and a `progress` event may carry the same list as `payload.steps`. The owner's phone shows the plan as a live card (Step N of M, current step, segmented bar) that opens the task's chat; see [android.md](android.md#live-task-progress). Send the plan when you start, then mark steps as you go.

## Settling your own work

Owner decision **D-66** (2026-12-14): agents settle their own finished work through this one supported path, instead
of leaving every item in _Ready to settle_ for the owner. Code: `server/agent-access/settle.ts` (facts + write),
`lib/agent-settle.ts` (pure rules, `test/agent-settle.test.ts`).

**When to settle.** Your run's work on the item is verifiably complete: the PR is merged or the change is live, and
you checked it (CI, a verification run, a live check). Settle with a one-line completion summary and evidence. If
you are not sure, leave it in _Ready to settle_ (or propose it with `jarvis_request_change`), never settle "to tidy up".

**How.** `jarvis_settle {itemId, runId?, summary, evidence: {prUrl?, verification?, note?}}`, or in the same call that
ends your run: `jarvis_run_update {runId, state: "done", summary, prUrl?, settle: {summary, evidence}}`.

**Hard limits (server-enforced, in this order; the error code is the refusal):**

| code                              | when                                                                                                           |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `self_settle_off`                 | the owner turned **Settings → Agents → "Agents may settle their own finished work"** off (default on)          |
| `bad_item`                        | areas, notes and conversations are never settled by agents                                                     |
| `area_owner_only`                 | the item's area says "Only I settle work here" (Area settings), or by rule: Finance-like and triage-only areas |
| `other_profile`                   | the item is assigned to another agent                                                                          |
| `not_your_run`                    | no run of yours is on the item (`jarvis_run_start`, or a task you started with `jarvis_start_task`)            |
| `not_found`                       | `runId` is not yours, or the item is AI-excluded/archived/unknown                                              |
| `other_run_active`                | another profile's run on the item is still running or waiting                                                  |
| `already_settled` / `closed`      | the item is already closed                                                                                     |
| `decision_open`                   | the item has an open or deferred decision: the owner answers first (agents never answer decisions)             |
| `open_children`                   | child work items are still open                                                                                |
| `settle_blocked`                  | validations don't all pass (the normal settle gate)                                                            |
| `summary` / `evidence` / `pr_url` | missing summary (<10 chars), no evidence, or a non-GitHub-PR `prUrl`                                           |

**What the owner sees.** The item is _Settled_ with `settledKind: "agent"` and the reason
"Settled by @profile: <summary>" (badge "Settled by agent"); Activity has the status row **by @profile** with the
evidence and an **Undo**; Today's "Settled automatically" card lists it with Undo; the inbox gets
"@profile settled “title”" (category Hermes complete, links to the item); the run gets a `progress` event
"Settled “title”", so a requester following the task sees it in `jarvis_updates`. `audit_log` gets `work.status`
(actor `agent:<profile>`, `agentSettle: true`).

**Undo.** One tap for 7 days (the `settle` work op, same as automatic settles): it reopens the item to the status it
had before ("Undid settle by @profile"). Reopen on the item page works any time.

## Sub-agent logs

Hermes writes each delegated sub-agent's live transcript to `<HERMES_HOME>/profiles/<profile>/cache/delegation/live/<deleg_id>/task-<n>.log`
(default profile: `<HERMES_HOME>/cache/delegation/live/…`). deploy.sh mounts only those `live` folders, read-only, at
`/hermes-delegation/<profile>` (`/hermes-delegation/default`; override the root with `JARVIS_DELEGATION_LOG_ROOT`); nothing
else of the Hermes home is visible to Atlas.

- Owner: `GET /api/hermes/subagent-log?path=<transcriptPath>` or `?profile=&delegationId=&task=`, plus `tail=<bytes>`
  (default 64 KB, max 256 KB). Owner only (`hermes.chat` + owner), `cache-control: no-store`.
- Agents: `jarvis_read_subagent_log` (scope `runs.write`), their own profile's logs only.
- Every part is checked against a strict pattern (profile id, `deleg_<hex>`, task 0–63), the resolved file must stay inside
  the profile's folder (symlinks out answer `not_found`), and credentials are masked (`server/ai/rules.ts maskSecrets` +
  key=value/Bearer redaction) over the tail plus 64 KB of context above it (so a multiline value or PEM body that starts
  above the tail is still caught); the tail is then cut from the masked text and its partial first line dropped (a tail
  with no newline returns nothing). No mount → `503 logs_unavailable`.

## Tasks: bots work in the task's chat

A coordinator does three things with work: it **creates** a task (`jarvis_create_item`), **starts or steers** it, and **hands it off**. The work itself never happens in the coordinator's own channel chat: these tools open or continue the **task's own chat** (docs/work.md "Task chats"), so the owner has one place to look. The channel chat keeps one line that links to the task.

| Tool                | Params                                    | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `jarvis_start_task` | `itemId`, `brief` (≤8000), `title?`       | Opens the task's chat with the brief on the agent that works on it (its assignee, else the agent of its area, else Atlas's, else the default assistant), registers the run there under that agent's profile and returns `{itemId, title, runId, ref, sessionId, worker, href, undoOpId}`. Refused: an area, note or conversation (`bad_item`), closed work (`closed`), AI off in the area (`ai_off`), a run already in flight in the chat (`already_working`), credentials in the brief, the daily cap (`daily_cap`, 40 starts per owner per day). |
| `jarvis_steer_task` | `itemId`, `message` (≤4000), `ownerAsked` | Posts into the task's chat: guidance for the run in flight, or the next message when nothing runs. **Only with `ownerAsked: true`**, and only when the owner asked for it in the conversation the agent is in. A steer the agent thought of itself is refused (`owner_only`): it raises a decision and the owner decides. Refused while the run waits on the owner (`waiting`) or the task has no chat (`no_chat`).                                                                                                                                |
| `jarvis_hand_off`   | `itemId`, `toProfile`, `brief`, `title?`  | Assigns the task to `toProfile` (a routed profile) and starts it there. If the task's chat is with another agent, a new chat with `toProfile` becomes the task's chat; the old one stays among the task's chats.                                                                                                                                                                                                                                                                                                                                   |

- **Every brief ends with how to report**: the run's `R-n`, `jarvis_run_event` for key moments (`type: "progress"` with a `moment`: what it found, made, is blocked on or handed off; one line each, at least one before it finishes), `jarvis_run_update` at the end, `jarvis_raise_decision` to ask the owner. The run is registered under the **working** agent's profile, so that agent's own token can report on it.
- **Undo** (Activity, 7 days for agent ops): a start or hand-off stops being "working" at once (the run is marked stopped and the assistant is asked to stop the turn); a hand-off also puts the assignee and the chat back. A task the same agent created is removed or archived by undoing its `create` op, as before.
- **Nothing else changes**: these tools cannot settle, spend, send outside Atlas or touch a device, and AI-excluded areas stay invisible.
- **A steer that is the bot's own idea is a suggestion** (F4): `jarvis_suggest` with `act: "steer"`, which the owner sends from the card. `jarvis_steer_task` is only for a steer the owner asked for.
- In every chat, what a coordinator started, handed off or steered is drawn as a done card on the agent surface with Open task and Undo (a task the same reply created and started is one card; Undo undoes both). A `jarvis_suggest` is drawn as its card, read back so it shows what it is now.

`jarvis_suggest` (scope `decisions.write`): `act` (`start` | `steer`), `itemId?` (the task; for `start` without it, Start creates a task titled `title`), `title`, `why` (≤300, one line from the owner's own work), `text` (what the agent is told), `evidence` (1–5 itemIds, all in one channel), `topic?` (`^[a-z][a-z_]{1,39}$`). Returns `{suggestionId, channelId, title, act}`. Refused (`refused`) for Finance, a channel closed to AI, evidence outside the channel, a kind the owner turned off, a repeat, a steer for a task that is not working, or a start for one that already is. Rules: docs/home-priorities.md H1–H8.

- The coordinator profiles' instructions (on the Hermes side) must tell them to use these tools; Atlas cannot make an agent work in a particular chat.

Tool errors come back as MCP tool results with `isError: true` and `{error, message}` (for example
`not_found`, `forbidden`, `owner_only`, `validation`, `decision_open` or `rate_limited`). They are
not JSON-RPC errors.

Suggested coordinator flow: `jarvis_create_item` (when the task does not exist) → `jarvis_start_task(itemId, brief)`, then one line to the owner linking the task. New work is filed under the area or project in the reply's `[Viewing: …]` line (the coordinator asks which one when the page names none), and the task is linked as `[title](href)`: the Atlas chat draws an `/areas?item=` link as a task chip (state and title) that opens the task's chat, with `session=` picked when the link names one (`components/coordinator/TaskChip.tsx`, `lib/task-link.ts`). Run and item cards in the Atlas chat open the task's chat too; the overview is in their menu. The agent in the task's chat reports with `jarvis_run_event`, ends with `jarvis_run_update(done, summary, prUrl)` (adding `settle {summary, evidence}` when the work is verifiably complete and no decision is open, see [Settling your own work](#settling-your-own-work)), then `jarvis_link(pr)` and, if it did not settle, `jarvis_update_item(status, nextAction)`.

A short tool-like delegation that needs no chat of its own can still be `jarvis_run_start` → `delegate_task`; it shows as a step in the parent thread.

Call `jarvis_run_event` instead of replying in chat when a background notice changes nothing for the owner.
`type: "notice"` folds it into the run card without a chat/Activity post. `lock.acquired` takes
`payload.lock` matching `{name, holder?, since?, mode?: "holds"|"waits"}`; `lock.released` clears it.
CI/release events may include `payload.pipeline` (≤6 `{stage, state, label?, url?}` chips; stages
build/ci/review/merge/deploy/live, states pending/running/ok/failed/skipped). `started`, `done`,
`failed`, `interrupted`, `resumed` are written only by run_start/run_update (not run_event).

Owner-only coordinator APIs (`work.use`, never agent tokens): `GET /api/coordinator/runs`
returns runs, their last 100 events (chronological) and lastLooked; `GET /api/coordinator/runs/[ref]/events?limit=`
returns one run's last events (1–200). `GET/POST /api/coordinator/looked` reads/upserts last-looked
markers for chat/needs/running/changes/context; POST `{surface, at?}` defaults to now and clamps future timestamps.

## Following tasks you started (docs/duet.md)

The agent that starts or hands off a task is its **requester** and follows it: `jarvis_updates` (cursor feed of progress, questions for you, owner decisions, approvals, silent chats, ends), `jarvis_wait_for_update` (long-poll ≤45 s), `jarvis_task_status` (state + next step + the chat's last reply, no model run), `jarvis_answer_question` (answer a `question_for_you` into the task chat). The task's agent asks its requester with `jarvis_ask_requester`. While updates are unread, every tool result carries one extra `[Atlas] N unread updates …` text block (and `structuredContent.atlasUpdates`). Owner decisions stay owner-only.

## Delegations (PR 3)

- **Register every delegation** as a run on the item it serves: `jarvis_run_start({itemId, title, delegationId, hermesSessionId?, transcriptPath?})`. Pass your own delegation/batch id as `delegationId`, so a retry after a timeout returns the same run instead of a duplicate.
- **Heartbeat:** any `jarvis_run_update` counts. A run still `running` with no update for **30 min** (`STALL_AFTER_MIN`, lib/agent-runs.ts) shows a **Stalled** badge on the item's Agent panel and the Agents strip, and a "Stalled" entry in **Needs you** linking to the item. Nothing is changed automatically: the run stays `running` until the agent or the owner acts.
- **Children:** on a batch result, send `children` (one `{title, state, summary}` per sub-agent) with the parent run's summary and `prUrl`. Atlas shows them under the run.
- **Transcript path / Hermes session / delegation id** are shown as copyable text. Atlas never opens the path or fetches the session.
- **Wording:** a run state `waiting` reads "Waiting". The label "Waiting for approval" appears only when an Atlas-started Hermes run or AI job is actually paused on a pending approval.

## Connecting a Hermes profile (owner step C)

This changes Hermes config and adds a secret, so the owner does it. Atlas code never changes
Hermes config.

1. **Mint the token.** Atlas → Settings → Agents → Agent access:
   - Name "Atlas", profile `chiefofstaff`, scopes as needed (default: everything but filing).
   - **Create token**, then **Copy**. It is shown once; Atlas stores only its hash.
2. **Put the token in the profile env.** Add one line to `~/.hermes/profiles/chiefofstaff/.env`:
   ```
   JARVIS_MCP_TOKEN=<paste>
   ```
3. **Add the server to the profile config.** In `~/.hermes/profiles/chiefofstaff/config.yaml`:
   ```yaml
   mcp_servers:
     jarvis:
       url: "https://jarvis.nickbolles.com/api/mcp"
       headers:
         Authorization: "Bearer ${JARVIS_MCP_TOKEN}"
       timeout: 60
   ```
   If env interpolation isn't available in your Hermes version, paste the token in place of
   `${JARVIS_MCP_TOKEN}`. The config file then holds a secret, so keep it at mode 600.
4. **Restart.** Start a new chiefofstaff session; the gateway may need a restart window to pick up
   new MCP servers.
5. **Check it works.**
   - Ask the agent to call `jarvis_tree`. It should list your areas, including Finance unless explicitly excluded from AI.
   - Then ask it to create a test item under Portfolio. In Atlas → Activity, the row reads "by @chiefofstaff" with Undo.
   - Undo it.
6. **Kill switch.** Settings → Agents → Agent access → ⋯ → **Revoke…**. To change what a token may do
   without replacing it, use ⋯ → **Edit scopes…** instead.

A signed-out probe must answer with Atlas' own 401:

```
curl -s -X POST https://jarvis.nickbolles.com/api/mcp -d '{}'
→ {"error":"Agent token required","code":"unauthenticated"}
```

## Code map

- `lib/agent-access.ts`: scopes, labels, mint schema
- `server/agent-access/tokens.ts`: mint / list / revoke, hash lookup, scope → caps, rate limit
- `server/agent-access/tools.ts`: tool definitions and the visibility filter (`agentItems`)
- `server/agent-access/todo-tools.ts`: household to-do tools over `server/tasks/**` (docs/tasks.md)
- `server/agent-access/mcp.ts`: JSON-RPC handling (initialize, ping, tools/list, tools/call) and auditing
- `app/api/mcp/route.ts`: transport and auth
- `app/api/settings/agents/tokens/**`: owner UI API (admin)
- `server/work/actor.ts`: `withVia` / `currentVia`
- Migration `0034_agent_access`: `agent_tokens`, `agent_runs`, plus the `via` / `created_via` / `updated_via` columns
- UI:
  - `components/agents/AgentAccessCard.tsx`
  - `components/work/AgentChip.tsx`
  - Agent panel runs list in `components/agents/AgentRuns.tsx`
- Tests: `test/agent-access.test.ts`, `e2e/agent-access.spec.ts`

## Home Assistant devices (proposal only)

`jarvis_propose_device_change` (`decisions.write`): `itemId`, `entityId`, `service`, `data?`, `reason`. Agents never operate devices. Atlas checks the proposal against the policy matrix and allowlist (`lib/ha-policy.ts`, no Home Assistant call), raises a Needs-you decision on the item with a House link (`/home-control?entity=…&propose=…`) and returns `{proposed: true, executed: false, risk, confirmAt}`. The owner confirms on House; high-risk actions (locks, alarm, opening a garage) need the explicit tick. Any direct control call running as an agent or scheduled job is refused (`needs_owner`). See docs/home-control.md.

## Decisions (D-n, coordinator workflow v3)

Every owner question is one persistent decision with a stable id `D-n` (per owner, never reused); refer to it by id and **never re-list open decisions in chat** — the Needs-you tab carries them.

- `jarvis_raise_decision` — `pack` = `{why?, facts?[{label,value}], options?[{choice,effect}], evidence?[{kind: pr|issue|board|diff|log|run|item|url|image|code, label, url?, text?}], unblocks?[]}`. `risk` flags: `permission`, `credential`, `device`, `money`, `destructive`, `public`. `defaultChoice` + `expiresAt` (10 min–30 days ahead) are allowed only for low-risk, reversible decisions; with any risk flag the call fails `default_risk`. When it expires, Atlas applies the default (audited, the owner can Undo).
- `jarvis_supersede_decision` (`decisions.write`): `ref`, `reason`, `replacement?` — closes a decision **this agent raised** (superseded by the new D-n, or withdrawn without a replacement). Other agents' decisions answer `not_yours`.
- Agents can never answer or defer a decision: only the owner session can (`POST /api/coordinator/decisions/<D-n>/answer`, `/defer`). Answers reach the agent through `jarvis_list_decisions` (`state: "answered"`, `since`).
- `jarvis_request_change` and `jarvis_propose_device_change` still raise one decision each, flagged `destructive` / `device` (so never defaulted).
