# Claude Duet ↔ Atlas: following tasks you started

Claude Duet (Anthropic's always-on personal agent, research preview) reaches Atlas through a Claude **custom connector**:
the remote MCP server `POST /api/mcp`, signed in with the "API key" method and the Atlas agent token **Claude Duet**
(profile `claude`, minted 2026-12-05). Duet runs in Anthropic's cloud, and the connection comes from there. It works
in turns: when the owner messages it, and in background **check-ins at set intervals** (Claude help: "It checks your
accounts at set intervals, so something urgent can arrive between checks"). In prod it calls `jarvis_get_item` on the
tasks it started every few hours.

This page covers how such an agent (Duet, or any coordinator token) starts work in Atlas, how progress and questions
get back to it, and how it answers "how is X going".

## What was wrong (prod evidence, 2026-12-05 → 12-08)

Duet made 90 MCP calls: 32 `jarvis_get_item`, 25 `jarvis_search`, 4 `jarvis_start_task`, 3 `jarvis_hand_off`,
1 `jarvis_steer_task`, and no other way to learn what happened.

1. **Task chats were told they were unattended scheduled runs.** `startTask` sent `policyInstructions()`, the
   away-scheduler text: "You are running unattended on a schedule … Do not make changes yourself with tools … list
   proposed changes as a `jarvis-proposals` block". The brief's footer, in the same message, said to report with
   `jarvis_run_event` / `jarvis_run_update`. The agents followed the system text:
   - R-213 (Mid-Continent reminders): "This unattended run also cannot write Jarvis progress or completion updates",
     plus a `raise_decision` proposal.
   - R-222 (light-bases to-do): "Blocked by this scheduled run's proposal-only restriction".
   - Only the away scheduler parses `jarvis-proposals`. In a task chat the block was dropped, so those questions
     reached nobody.
2. **Runs never ended.** R-213, R-214 and R-222 (all started by Duet) and R-242 are still `running`, each with only a
   `started` event, while their chat turns `completed` minutes later. Duet's `jarvis_get_item` showed "running,
   summary null" for days.
3. **Nothing reached the requester.** No tool returned "what changed since I last looked", and nothing told Duet
   to look. Owner decisions (D-n) on its tasks, approval waits and failures (R-199/R-200/R-207 failed on command
   approval timeouts) were only visible in the Atlas UI.
4. **"How is X going" had no good answer.** `jarvis_get_item` returns run rows, but not the task chat's latest reply
   (where the real answer was) and not whether the chat had stopped.

## What the client can and can't do (designing within it)

- Atlas MCP is stateless streamable HTTP with JSON responses only (no SSE stream, `GET` = 405). Claude connectors are
  brokered from Anthropic's cloud. No documented Claude client shows server-initiated MCP notifications
  (`notifications/resources/updated`, progress) to the model between turns. Duet's own docs describe interval
  check-ins, not pushes.
- So the server can only speak **inside tool results**. The design uses three channels the client already has:
  - the next tool result (piggyback);
  - an explicit feed read;
  - a bounded long-poll while Duet is actively waiting in a turn.

## Design (shipped)

### 1. Task chats report (root cause fix)

`startTask` now sends `taskInstructions()`:

- "you are working an Atlas task in its own chat, started for the owner by @claude";
- reporting tools are always allowed and expected;
- doing what the brief asks is in scope;
- ask before anything beyond the brief;
- settle the task only when the work is verifiably complete, with a summary and evidence (`jarvis_run_update` `settle`, D-66; [agent-tools.md](agent-tools.md#settling-your-own-work)), never with an open decision or on another agent's item;
- never merge / deploy / spend / message people;
- device changes stay proposals.

The scheduled-run text is unchanged and still used by the away scheduler. The area's autonomy still bounds changes
beyond the brief. The footer also names the requester and `jarvis_ask_requester`.

### 2. Requester feed: `jarvis_updates` (work.read)

A run's requester is the token that started it (`agent_runs.token_id`, already recorded by `jarvis_start_task` /
`jarvis_hand_off`). The feed covers those runs (live, or ended in the last 14 days) as compact entries, oldest first,
behind a per-token cursor (settings `agent_feed:<tokenId>`). The first read goes back 48 h. Kinds:

| kind                                          | from                                                                                      |
| --------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `progress`                                    | run events: progress (with moment), notice, ci, release, lock                             |
| `done` / `failed` / `interrupted` / `resumed` | run lifecycle events                                                                      |
| `question_for_you`                            | `jarvis_ask_requester` addressed to this token (`questionId`, `choices`)                  |
| `answered`                                    | an answer to a question on the run (written by someone else)                              |
| `owner_decision`                              | a D-n raised on a followed task (only the owner answers)                                  |
| `owner_answered`                              | the owner answered or a default applied, on a followed task or on a D-n this agent raised |
| `approval_needed`                             | the task chat waits on an owner approval                                                  |
| `chat_idle`                                   | the chat's turn ended and its agent reported nothing during it                            |

The agent's own acts (its start, its answers) are left out. Reading moves the cursor (`peek` leaves it; `cursor`
re-reads). Each read also returns `openQuestions` (unanswered, whatever the cursor) and `following` (live runs).

### 3. Piggyback digest on every result

When the token has unread entries, every successful tool result gets one more text block, and the same line goes
into `structuredContent.atlasUpdates`:

`[Atlas] 3 unread updates on tasks you started: 1 question for you, 2 progress reports. Call jarvis_updates to read them and answer with jarvis_answer_question.`

The first content block is unchanged. The feed tools themselves don't carry the line. A cheap pre-check skips tokens
that never started a run or raised a decision. A digest failure never fails the call.

### 4. `jarvis_wait_for_update` (work.read)

Long-poll for use inside a turn, for example right after starting a task or answering a question: `timeoutSec` up
to 45 (default 20), and an optional `itemId` to wake only for that task. It polls local tables every 2 s and makes
no model or Hermes calls.

### 5. `jarvis_task_status` (work.read): "how is X going"

Makes no model run. Returns:

- `state`: `not_started`, `working`, `needs_your_answer`, `waiting_for_owner_approval`, `waiting_for_owner_decision`,
  `stopped_without_report`, `done`, `failed` or `interrupted` (one rule: `deriveTaskState`);
- `next`: what the agent should do next;
- the latest runs with their recent events;
- `chat`: turn state, pending approval and the chat's **last reply** (≤1500 chars; needs `tasks.run`; one Hermes
  GET with a 6 s cap; masked like every result);
- open owner decisions and questions for you.

A turn Atlas still thinks is live is refreshed first, with one reconcile.

### 6. Questions both ways, without touching owner decisions

- The worker asks with `jarvis_ask_requester` (`runs.write`, own run only). This only works when another agent's live
  token started the run; otherwise it gets `no_requester` (ask the owner with `jarvis_raise_decision`). A run can
  have at most 3 open questions. The question is stored as a run event `question` and shows on the run card as
  "Question".
- The requester answers with `jarvis_answer_question` (`tasks.run`). Only the addressed token can answer, once. The
  answer goes into the task chat: guidance for the turn in flight, or else the next message. It is refused while the
  chat waits on an owner approval. It is stored as a run event `answer` plus an Activity line.
- Owner decisions (D-n), approvals, settling and abandoning stay owner-only. Duet sees them in its feed and tells the
  owner. It can't answer them.
- To ask the task's agent about status, a requester calls `jarvis_task_status` first (free). If the owner wants the
  agent asked, the requester uses `jarvis_steer_task` (`ownerAsked`), and the reply comes back as the chat's next
  turn: `chat_idle` or progress in the feed, and `lastReply` in status.

### Scopes

No new scope. The feed, wait and status tools use `work.read`. `jarvis_ask_requester` uses `runs.write`.
`jarvis_answer_question` uses `tasks.run`, because it writes into a chat and can start a model turn. Claude Duet's
token already has all of these. Hermes sessions cache `tools/list`, so start a new chat. Duet's connector is
stateless and lists tools per session.

## Acceptance script (about 3 minutes, from Claude Duet)

1. "Create an Atlas task under Portfolio called _Duet check: count open PRs on Personal-dashboard_, and start it on
   devchief with this brief: count open PRs, then ask me (Claude) whether to include drafts before finishing."
   - Expect a task link and R-n.
2. Wait ~1 min, then: "Anything new on my Atlas tasks?"
   - Expect Duet to call `jarvis_updates`, or to mention the `[Atlas]` line from any call, and to list progress plus
     a question for it.
3. "Tell it to include drafts."
   - Expect `jarvis_answer_question`, delivered as guidance or a message.
4. "How is the PR count task going?"
   - Expect `jarvis_task_status`: state, last reply, next step.
5. In Atlas, open the task.
   - Expect the run card to show Question / Answered, and Activity to say "@claude answered R-n's question".
   - Archive the task afterwards.

## Deferred

- **MCP resources + `resources/subscribe`**: there is no client that would surface them today; revisit if Duet or
  claude.ai shows notifications.
- **Server-side reconcile of silent runs** (marking R-n `interrupted` when its chat ended long ago without a report):
  the feed and status already say so. Changing run state needs an owner decision on stall policy.
- **Push to the owner when a requester question waits more than N hours**, and digest batching across tokens.
- **Parsing a `jarvis-proposals` block from task chats** (older agents still emit it): not needed once the
  instructions are fixed. It would be a fallback.
- **Back-filling the stuck R-213/R-214/R-222/R-242**: they are older than the 48 h first-read window.
  `jarvis_task_status` reports them as `stopped_without_report`, and closing them is the owner's call.

## Code map

- `lib/agent-feed.ts`: kinds, cursor, digest line, `deriveTaskState`, `NEXT_STEP` (pure)
- `server/agent-access/feed.ts`: followed runs, entries, stored cursor, open questions
- `server/agent-access/feed-tools.ts`: the five tools
- `server/work/requester-questions.ts`: ask / answer (run events `question` / `answer`, delivery into the chat)
- `server/agent-access/mcp.ts`: digest piggyback, server instructions
- `server/work/task-runs.ts`: `taskInstructions`, footer with requester
- `server/agent-access/visibility.ts`: `agentItems` / `visible`, moved out of tools.ts to avoid import cycles
- Tests: `test/agent-feed.test.ts` (MCP against the mock assistant), `e2e/duet-feed.spec.ts`
