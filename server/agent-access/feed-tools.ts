import "server-only";
import { z } from "zod";
import { NEXT_STEP, deriveTaskState } from "@/lib/agent-feed";
import { liveOfRun } from "@/lib/agent-runs";
import { runRef } from "@/lib/cw-runs";
import { latestReply } from "@/integrations/hermes/service";
import { reconcileRun } from "@/server/assistant";
import { ensureRunSeqs, listRunEvents, resolveRun, runIdentifier } from "@/server/work/run-events";
import { listDecisionRows } from "@/server/work/decision-store";
import { answerQuestion, askRequester } from "@/server/work/requester-questions";
import { approvalText, latestTurn, openQuestions, readFeed, runsOn, unread } from "./feed";
import { visible } from "./visibility";
import type { ToolDef } from "./tools";

// Local generic helper avoids evaluating the tools.ts registry during its own initialization.
const tool = <S extends z.ZodType>(t: ToolDef<S>) => t as unknown as ToolDef;
const id = z.string().trim().min(1).max(64);

/** Long-poll knobs (tests shorten the poll). */
export const WAIT = { pollMs: 2_000, maxSec: 45, defaultSec: 20 };
/** How long the status tool waits for the task chat's last reply before answering without it. */
export const REPLY_TIMEOUT_MS = 6_000;
/** Longest last reply returned (the full reply is in Atlas). */
export const REPLY_MAX = 1_500;

/** Tools that read the feed themselves: no digest line on their results. */
export const FEED_TOOL_NAMES = new Set(["jarvis_updates", "jarvis_wait_for_update"]);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function within<T>(p: Promise<T>, ms: number): Promise<T | "timeout"> {
  let t: NodeJS.Timeout;
  return Promise.race([p.finally(() => clearTimeout(t)), new Promise<"timeout">((r) => (t = setTimeout(() => r("timeout"), ms)))]);
}

/**
 * The requester side of tasks (docs/duet.md): read what happened on tasks you started (feed + long-poll), ask Atlas
 * how one task is doing, and answer the questions their agents ask you. Plus the worker side: ask the requester.
 */
export const FEED_TOOLS: ToolDef[] = [
  tool({
    name: "jarvis_updates",
    description:
      "What happened on the tasks you started or handed off since you last looked: progress, questions for you (answer with jarvis_answer_question), decisions only the owner can answer (D-n), approvals waiting on the owner, chats that stopped without a report, finished and failed runs. Oldest first; reading moves your cursor, so each update is returned once (peek: true leaves it). Also lists your unanswered questions and the runs you follow. Call it at the start of every check-in and whenever a tool result carries an [Atlas] line. Returns {updates[{id, at, kind, itemId, task, run?, text, questionId?, choices?, decision?, answer?}], cursor, more, openQuestions, following}.",
    scope: "work.read",
    input: z
      .object({
        peek: z.boolean().optional(),
        /** re-read from an earlier cursor */
        cursor: z.string().trim().max(400).optional(),
        limit: z.number().int().min(1).max(50).optional(),
      })
      .strict(),
    run: ({ peek, cursor, limit }, { agent }) => readFeed(agent, { peek, cursor, limit }),
  }),
  tool({
    name: "jarvis_wait_for_update",
    description:
      "Wait (up to timeoutSec, default 20, max 45) until there is something new on the tasks you started, then return it like jarvis_updates. Use it when you are actively waiting on a task, e.g. right after jarvis_start_task or jarvis_answer_question; optional itemId waits for that task only (other updates still come back). Returns timedOut: true with no updates when nothing happened.",
    scope: "work.read",
    input: z
      .object({
        timeoutSec: z.number().int().min(1).max(WAIT.maxSec).optional(),
        itemId: id.optional(),
      })
      .strict(),
    run: async ({ timeoutSec = WAIT.defaultSec, itemId }, { agent }) => {
      if (itemId) visible(agent.user.id, itemId);
      const started = Date.now();
      const deadline = started + timeoutSec * 1000;
      for (;;) {
        const pending = unread(agent).entries.filter((e) => !itemId || e.itemId === itemId);
        if (pending.length) return { ...readFeed(agent), waitedSec: Math.round((Date.now() - started) / 1000), timedOut: false };
        const left = deadline - Date.now();
        if (left <= 0) return { ...readFeed(agent, { peek: true }), waitedSec: timeoutSec, timedOut: true };
        await sleep(Math.min(WAIT.pollMs, left));
      }
    },
  }),
  tool({
    name: "jarvis_task_status",
    description:
      "Ask Atlas how one task is going, without bothering its agent (no model run). Returns {task, state, next, runs (latest first, with their recent events), chat {turn, pendingApproval?, lastReply?}, ownerDecisions (open D-n: only the owner answers those), questionsForYou}. state: not_started | working | needs_your_answer | waiting_for_owner_approval | waiting_for_owner_decision | stopped_without_report | done | failed | interrupted; next says what to do. lastReply (the task chat's latest answer, up to 1500 characters) needs the tasks.run scope. Use this to answer the owner's \"how is X going\".",
    scope: "work.read",
    input: z.object({ itemId: id }).strict(),
    run: async ({ itemId }, { agent }) => {
      const item = visible(agent.user.id, itemId);
      ensureRunSeqs(agent.user.id);
      const runs = runsOn(agent.user.id, item.id);
      const latest = runs[0] ?? null;
      const session = latest?.hermesSessionId ?? item.primarySessionId ?? null;
      let turn = session ? latestTurn(agent.user.id, session, latest?.startedAt) : null;
      // Atlas' record of a turn in flight can lag: refresh that one turn from the assistant (one call).
      if (turn && (liveOfRun(turn.status) === "running" || liveOfRun(turn.status) === "waiting")) {
        const refreshed = await within(
          reconcileRun(turn.runId).catch(() => null),
          REPLY_TIMEOUT_MS,
        );
        if (refreshed !== "timeout" && refreshed) turn = latestTurn(agent.user.id, session!, latest?.startedAt);
      }
      const turnLive = turn ? liveOfRun(turn.status) : null;
      const turnKind = !turn ? null : turn.status === "waiting_for_approval" ? "approval" : turnLive === "running" ? "running" : "ended";
      const events = runs.length ? listRunEvents(agent.user.id, { runIds: runs.slice(0, 3).map((r) => r.id), limit: 60 }) : [];
      const decisions = listDecisionRows(agent.user.id, { itemIds: [item.id], states: ["open"] });
      const mine = runs.filter((r) => r.tokenId === agent.tokenId);
      const questions = openQuestions(agent, mine);
      let lastReply: { at: string | null; text: string; truncated: boolean } | null = null;
      let chatNote: string | undefined;
      if (session && agent.scopes.includes("tasks.run")) {
        const r = await within(
          latestReply(agent.user, session).catch(() => "error" as const),
          REPLY_TIMEOUT_MS,
        );
        if (r === "timeout") chatNote = "The task chat did not answer in time; try again shortly.";
        else if (r === "error") chatNote = "The task chat could not be read.";
        else if (r) lastReply = { at: r.at, text: r.text.slice(0, REPLY_MAX), truncated: r.text.length > REPLY_MAX };
      } else if (session) chatNote = "Reading the task chat needs the tasks.run scope.";
      const state = deriveTaskState({
        runState: latest?.state ?? null,
        turn: turnKind,
        // Ended without a single report from its agent during that turn (heartbeats move updatedAt).
        turnEndedAfterReport: !!(turn?.completedAt && latest && latest.updatedAt <= turn.startedAt),
        openQuestionsForYou: questions.length,
        openOwnerDecisions: decisions.length,
      });
      return {
        task: {
          id: item.id,
          title: item.title,
          status: item.status,
          nextAction: item.nextAction || undefined,
          href: `/areas?item=${encodeURIComponent(item.id)}&tab=chat`,
        },
        state,
        next: NEXT_STEP[state],
        runs: runs.slice(0, 3).map((r) => ({
          run: runRef(r.seq),
          worker: r.profile,
          state: r.state,
          startedByYou: r.tokenId === agent.tokenId,
          summary: r.summary ?? undefined,
          prUrl: r.prUrl ?? undefined,
          startedAt: r.startedAt,
          lastReportAt: r.updatedAt,
          finishedAt: r.finishedAt ?? undefined,
          events: events
            .filter((e) => e.runId === r.id)
            .slice(-8)
            .map((e) => ({ at: e.at, type: e.type, text: e.summary })),
        })),
        chat: session
          ? {
              turn: turnKind ?? "none",
              ...(turn?.completedAt ? { turnEndedAt: turn.completedAt } : {}),
              ...(turn && turnKind === "approval" ? { pendingApproval: approvalText(turn) } : {}),
              lastReply,
              ...(chatNote ? { note: chatNote } : {}),
            }
          : null,
        ownerDecisions: decisions.map((d) => ({ ref: d.ref, question: d.question, choices: d.choices, askedAt: d.createdAt })),
        questionsForYou: questions.map((q) => ({
          questionId: q.id,
          run: q.runRef,
          question: typeof q.payload.text === "string" ? q.payload.text : q.summary,
          choices: Array.isArray(q.payload.choices) ? q.payload.choices : undefined,
          askedAt: q.at,
        })),
      };
    },
  }),
  tool({
    name: "jarvis_answer_question",
    description:
      "Answer a question the agent working one of your tasks asked YOU (kind question_for_you in jarvis_updates). The answer goes into the task's chat: guidance for its turn in flight, else its next message. Only for questions addressed to you; owner decisions (D-n) are the owner's alone. Refused while the chat waits on the owner (waiting) or when already answered. Returns {questionId, answerId, run, delivered, href}.",
    scope: "tasks.run",
    input: z.object({ questionId: z.string().trim().min(1).max(64), answer: z.string().trim().min(1).max(2000) }).strict(),
    run: ({ questionId, answer }, { agent, correlationId }) =>
      answerQuestion(
        { user: agent.user, profile: agent.profile, tokenId: agent.tokenId },
        (i) => visible(agent.user.id, i),
        { questionId, answer },
        correlationId,
      ),
  }),
  tool({
    name: "jarvis_ask_requester",
    description:
      "Ask the agent that started your task (its requester, e.g. @claude) a question about the request: a detail, which option it meant. It sees it in its Atlas updates; its answer arrives in this chat as a message. For your own run only, and only when another agent started it (otherwise ask the owner with jarvis_raise_decision). Decisions that need the owner (money, devices, credentials, anything destructive) always go to jarvis_raise_decision. At most 3 unanswered at a time. Returns {questionId, run, to}.",
    scope: "runs.write",
    input: z
      .object({
        runId: runIdentifier,
        question: z.string().trim().min(1).max(1000),
        choices: z.array(z.string().trim().min(1).max(120)).max(6).optional(),
      })
      .strict(),
    run: ({ runId, question, choices }, { agent, correlationId }) => {
      ensureRunSeqs(agent.user.id);
      visible(agent.user.id, resolveRun(agent.user.id, runId).itemId);
      return askRequester(
        { userId: agent.user.id, profile: agent.profile, tokenId: agent.tokenId, via: agent.via },
        { runId, question, choices },
        correlationId,
      );
    },
  }),
];
