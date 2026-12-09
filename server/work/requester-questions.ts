import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { audit } from "@/server/audit";
import { HttpError } from "@/server/http/errors";
import { detectSensitivity } from "@/server/ai/rules";
import { maskAccountNumbers } from "@/lib/ai-redact";
import { liveOfRun } from "@/lib/agent-runs";
import { runRef } from "@/lib/cw-runs";
import { isClosed, type WorkItem } from "@/lib/work";
import { ensureRunSeqs, recordRunEvent, resolveRun } from "./run-events";
import { activeRun, type TaskCaller, type TaskRunDeps } from "./task-runs";
import { event } from "./store";
import * as assistant from "@/server/assistant";

/**
 * Questions between a task's agent and the agent that asked for the task (docs/duet.md). They are not owner
 * decisions: a decision (D-n) stays the owner's to answer. A requester question is a run event of type
 * "question" addressed to the requester's token; the answer is a run event "answer" and is delivered into the
 * task's chat, so the task's agent reads it and carries on. The owner sees both on the run (Activity) and can
 * still say something else in the chat.
 */

/** Open questions one run may have waiting on its requester. */
export const MAX_OPEN_QUESTIONS = 3;

type AnswerDeps = Pick<TaskRunDeps, "startRun" | "steerRun">;
const defaultDeps: AnswerDeps = {
  startRun: (...args) => assistant.startRun(...args),
  steerRun: (...args) => assistant.steerRun(...args),
};

/** Every question and answer on a run (by type, not a recent-activity window, so the guards stay authoritative). */
export function questionEvents(userId: string, runIds: string[]) {
  if (!runIds.length) return [];
  const E = schema.runEvents;
  return getDb()
    .select()
    .from(E)
    .where(and(eq(E.userId, userId), inArray(E.runId, runIds), inArray(E.type, ["question", "answer"])))
    .all()
    .map((e) => ({
      id: e.id,
      runId: e.runId,
      type: e.type,
      summary: e.summary,
      at: e.createdAt,
      payload: JSON.parse(e.payloadJson) as Record<string, unknown>,
    }));
}

function questionsOf(userId: string, runId: string) {
  const events = questionEvents(userId, [runId]);
  const answered = new Set(events.filter((e) => e.type === "answer").map((e) => String(e.payload.questionId ?? "")));
  return { events, open: events.filter((e) => e.type === "question" && !answered.has(e.id)), answered };
}

/** The task's agent asks its requester. Only on its own run, and only when another agent's token started it. */
export function askRequester(
  caller: { userId: string; profile: string; tokenId: string; via: string },
  input: { runId: string; question: string; choices?: string[] },
  correlationId: string,
  now = new Date(),
) {
  ensureRunSeqs(caller.userId);
  const db = getDb();
  return db.transaction(
    (tx) => {
      const run = resolveRun(caller.userId, input.runId, tx);
      if (run.profile !== caller.profile) throw new HttpError(404, "not_found", "No run with that id for this agent");
      const noRequester = () => new HttpError(409, "no_requester", "No other agent is following this run. Ask the owner with jarvis_raise_decision instead");
      if (!run.tokenId || run.tokenId === caller.tokenId) throw noRequester();
      const requester = tx
        .select({ profile: schema.agentTokens.profile, revokedAt: schema.agentTokens.revokedAt })
        .from(schema.agentTokens)
        .where(and(eq(schema.agentTokens.id, run.tokenId), eq(schema.agentTokens.userId, caller.userId)))
        .get();
      if (!requester || requester.revokedAt || requester.profile === caller.profile) throw noRequester();
      if (run.state === "done" || run.state === "failed") throw new HttpError(409, "closed", "This run has ended");
      const question = input.question.trim();
      if (detectSensitivity(question) === "credentials") throw new HttpError(409, "credentials", "A question can't carry credentials");
      if (questionsOf(caller.userId, run.id).open.length >= MAX_OPEN_QUESTIONS)
        throw new HttpError(409, "too_many_questions", `This run already has ${MAX_OPEN_QUESTIONS} unanswered questions. Wait for an answer`);
      const to = `agent:${requester.profile}`;
      const choices = input.choices?.map((c) => c.trim()).filter(Boolean);
      const questionId = recordRunEvent(tx, {
        userId: caller.userId,
        runId: run.id,
        type: "question",
        summary: `Asked @${requester.profile}: ${question}`.replace(/\s+/g, " ").slice(0, 300),
        payload: { to, requesterTokenId: run.tokenId, text: maskAccountNumbers(question), ...(choices?.length ? { choices } : {}) },
        via: caller.via,
      });
      tx.update(schema.agentRuns).set({ updatedAt: now.toISOString() }).where(eq(schema.agentRuns.id, run.id)).run();
      audit({ actor: caller.via, action: "agent.ask_requester", source: "agent", sourceRecord: questionId, result: "ok", correlationId, detail: { to } });
      return {
        questionId,
        run: runRef(run.seq)!,
        to,
        note: `@${requester.profile} sees it in its Atlas updates. Its answer arrives in this chat as a message.`,
      };
    },
    { behavior: "immediate" },
  );
}

/**
 * The requester answers. The answer goes into the task's chat: guidance for the turn in flight, else the next
 * message. Refused while that chat waits on an owner approval, and for a question that was already answered.
 */
export async function answerQuestion(
  caller: TaskCaller,
  see: (itemId: string) => WorkItem,
  input: { questionId: string; answer: string },
  correlationId: string,
  deps: AnswerDeps = defaultDeps,
) {
  const { user } = caller;
  const via = `agent:${caller.profile}`;
  const row = getDb()
    .select()
    .from(schema.runEvents)
    .where(and(eq(schema.runEvents.id, input.questionId), eq(schema.runEvents.userId, user.id), eq(schema.runEvents.type, "question")))
    .get();
  const payload = row ? (JSON.parse(row.payloadJson) as Record<string, unknown>) : null;
  if (!row || !payload || payload.requesterTokenId !== caller.tokenId) throw new HttpError(404, "not_found", "No question for you with that id");
  const run = getDb()
    .select()
    .from(schema.agentRuns)
    .where(and(eq(schema.agentRuns.id, row.runId), eq(schema.agentRuns.userId, user.id)))
    .get();
  if (!run) throw new HttpError(404, "not_found", "No question for you with that id");
  const item = see(run.itemId);
  // Answering can start a model turn: never on work the owner closed (same rule as steering).
  if (item.archived || isClosed(item.status)) throw new HttpError(409, "closed", "This task is closed. Ask the owner to reopen it first");
  if (questionsOf(user.id, run.id).answered.has(row.id)) throw new HttpError(409, "answered", "That question was already answered");
  const answer = input.answer.trim();
  if (!answer) throw new HttpError(400, "answer", "Say the answer");
  if (detectSensitivity(answer) === "credentials") throw new HttpError(409, "credentials", "An answer can't carry credentials");
  const sessionId = run.hermesSessionId ?? item.primarySessionId;
  if (!sessionId) throw new HttpError(409, "no_chat", "This task has no chat to answer in");
  const ref = runRef(run.seq);
  const asked = typeof payload.text === "string" ? payload.text : row.summary;
  const text = maskAccountNumbers(
    `Answer from @${caller.profile} to your question${ref ? ` on ${ref}` : ""} ("${asked.replace(/\s+/g, " ").slice(0, 200)}"):\n\n${answer}`,
  );
  const running = activeRun(user.id, sessionId);
  if (running && liveOfRun(running.status) !== "running")
    throw new HttpError(409, "waiting", "The task's chat is waiting on the owner. Nothing can be sent until that is answered");
  const delivered: "guidance" | "message" = running ? "guidance" : "message";
  // Reserve the answer first (check + insert in one immediate transaction), so overlapping calls can't both
  // deliver; a failed delivery removes the reservation and the question is open again.
  const answerId = getDb().transaction(
    (tx) => {
      if (questionsOf(user.id, run.id).answered.has(row.id)) throw new HttpError(409, "answered", "That question was already answered");
      return recordRunEvent(tx, {
        userId: user.id,
        runId: run.id,
        type: "answer",
        summary: `@${caller.profile} answered: ${answer}`.replace(/\s+/g, " ").slice(0, 300),
        payload: { questionId: row.id, delivered },
        via,
      });
    },
    { behavior: "immediate" },
  );
  try {
    if (running) await deps.steerRun(user, running.runId, text, correlationId);
    else await deps.startRun(user, { sessionId, input: text, idempotencyKey: `answer:${row.id}` }, correlationId);
  } catch (err) {
    getDb().delete(schema.runEvents).where(eq(schema.runEvents.id, answerId)).run();
    throw err;
  }
  getDb().transaction((tx) => event(tx, item.id, user.id, { kind: "agent_run", reason: `@${caller.profile} answered ${ref ?? "the run"}'s question` }));
  audit({ actor: via, action: "agent.answer_question", source: "agent", sourceRecord: row.id, result: "ok", correlationId, detail: { delivered } });
  return { questionId: row.id, answerId, run: ref, delivered, href: `/areas?item=${encodeURIComponent(item.id)}&tab=chat` };
}
