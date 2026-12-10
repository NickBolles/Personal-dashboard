import "server-only";
import { createHash } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { getSetting, setSetting } from "@/server/settings";
import { HttpError } from "@/server/http/errors";
import { liveOfRun, isStalled, type AgentRunState } from "@/lib/agent-runs";
import { runRef, type RunEvent } from "@/lib/cw-runs";
import { afterCursor, cursorAfter, decodeCursor, encodeCursor, sortEntries, type FeedEntry, type FeedKind } from "@/lib/agent-feed";
import { questionEvents } from "@/server/work/requester-questions";
import { listDecisionRows } from "@/server/work/decision-store";
import { agentItems } from "./visibility";
import type { AgentPrincipal } from "./tokens";

/**
 * The requester feed (docs/duet.md). An agent that starts or hands off a task through MCP (jarvis_start_task /
 * jarvis_hand_off) is that run's requester: agent_runs.token_id is its token. Everything that then happens on
 * those runs — progress, questions addressed to it, owner decisions on the task, the chat stopping without a
 * report, the end — is read back here as compact entries behind a per-token cursor. Nothing here writes work.
 */

/** Runs older than this that have ended are not followed any more. */
export const FOLLOW_DAYS = 14;
/** A token with no cursor yet starts this far back, so the first read is a short catch-up, not a history dump. */
export const FIRST_READ_HOURS = 48;
export const FEED_MAX = 50;

const R = schema.agentRuns;
const H = schema.runs;
const stateKey = (tokenId: string) => `agent_feed:${tokenId}`;
type FeedState = { cursor: string };
type RunRow = typeof R.$inferSelect;
type HermesRow = typeof H.$inferSelect;

const TERMINAL: readonly string[] = ["done", "failed"];
const one = (s: string, max = 300) => s.replace(/\s+/g, " ").trim().slice(0, max);

/** The runs this token started (as requester), still live or ended within FOLLOW_DAYS, on items agents may see. */
export function followedRuns(agent: AgentPrincipal, now = new Date()): RunRow[] {
  const cutoff = new Date(now.getTime() - FOLLOW_DAYS * 86_400_000).toISOString();
  const { byId } = agentItems(agent.user.id);
  return getDb()
    .select()
    .from(R)
    .where(and(eq(R.userId, agent.user.id), eq(R.tokenId, agent.tokenId)))
    .orderBy(desc(R.startedAt))
    .limit(200)
    .all()
    .filter((r) => byId.has(r.itemId) && (!TERMINAL.includes(r.state) || (r.finishedAt ?? r.updatedAt) >= cutoff));
}

/** The latest assistant turn Atlas started in a chat since `since` (Atlas' own record; no Hermes call). */
export function latestTurn(userId: string, sessionId: string, since?: string): HermesRow | null {
  return (
    getDb()
      .select()
      .from(H)
      .where(and(eq(H.userId, userId), eq(H.sessionId, sessionId)))
      .orderBy(desc(H.startedAt))
      .limit(5)
      .all()
      .find((h) => !since || h.startedAt >= since) ?? null
  );
}

export function approvalText(h: Pick<HermesRow, "pendingApproval">): string | null {
  if (!h.pendingApproval) return null;
  try {
    const p = JSON.parse(h.pendingApproval) as { description?: unknown; command?: unknown };
    return one(String(p.description ?? p.command ?? "An action in the task's chat"), 200);
  } catch {
    return "An action in the task's chat";
  }
}

/** Question events addressed to this token that nobody answered yet (any cursor, whole history). */
export function openQuestions(agent: AgentPrincipal, runs: RunRow[]) {
  const seq = new Map(runs.map((r) => [r.id, r.seq]));
  const evs = questionEvents(
    agent.user.id,
    runs.map((r) => r.id),
  );
  const answered = new Set(evs.filter((e) => e.type === "answer").map((e) => String(e.payload.questionId ?? "")));
  return evs
    .filter((e) => e.type === "question" && e.payload.requesterTokenId === agent.tokenId && !answered.has(e.id))
    .map((e) => ({ ...e, runRef: runRef(seq.get(e.runId)) }));
}

const KIND_OF: Partial<Record<RunEvent["type"], FeedKind>> = {
  progress: "progress",
  notice: "progress",
  ci: "progress",
  "release.staged": "progress",
  "release.live": "progress",
  "lock.acquired": "progress",
  "lock.released": "progress",
  done: "done",
  failed: "failed",
  interrupted: "interrupted",
  resumed: "resumed",
  answer: "answered",
};

/** Most events read per feed call; readFeed pages FEED_MAX of them and the cursor picks up the rest next time. */
export const EVENTS_MAX = 500;

/** Run events after `since`, OLDEST first (so a long gap is paged from the start, never skipped). */
function eventsAfter(userId: string, runs: RunRow[], since?: string): (RunEvent & { ord: string })[] {
  const E = schema.runEvents;
  const seqOf = new Map(runs.map((r) => [r.id, r.seq]));
  return getDb()
    .select({ e: E, rowid: sql<number>`${E}.rowid` })
    .from(E)
    .where(
      and(
        eq(E.userId, userId),
        inArray(
          E.runId,
          runs.map((r) => r.id),
        ),
        since ? gt(E.createdAt, since) : undefined,
      ),
    )
    .orderBy(asc(E.createdAt), sql`${E}.rowid asc`)
    .limit(EVENTS_MAX)
    .all()
    .map(({ e, rowid }) => ({
      ord: `e${String(rowid).padStart(12, "0")}`,
      id: e.id,
      runId: e.runId,
      runRef: runRef(seqOf.get(e.runId)),
      type: e.type as RunEvent["type"],
      summary: e.summary,
      payload: JSON.parse(e.payloadJson) as Record<string, unknown>,
      via: e.via,
      at: e.createdAt,
    }));
}

/** The approval prompt's own id (request id), else its text: one entry per prompt, however often it is polled. */
function approvalKey(h: Pick<HermesRow, "pendingApproval">): string {
  try {
    const p = JSON.parse(h.pendingApproval ?? "{}") as { requestId?: unknown; request_id?: unknown; promptId?: unknown };
    const id = p.requestId ?? p.request_id ?? p.promptId;
    if (typeof id === "string" && id) return id.slice(0, 80);
  } catch {
    /* fall through */
  }
  return createHash("sha256")
    .update(h.pendingApproval ?? "")
    .digest("hex")
    .slice(0, 16);
}

const seenKey = (tokenId: string) => `agent_feed_seen:${tokenId}`;
/** When this token's feed first saw a derived entry (approvals have no event row of their own). Kept for 14 days. */
function seenAt(agent: AgentPrincipal, key: string, now: Date): string {
  const seen = getSetting<Record<string, string>>(seenKey(agent.tokenId)) ?? {};
  if (seen[key]) return seen[key];
  const cutoff = new Date(now.getTime() - FOLLOW_DAYS * 86_400_000).toISOString();
  const kept = Object.fromEntries(Object.entries(seen).filter(([, at]) => at >= cutoff));
  kept[key] = now.toISOString();
  setSetting(seenKey(agent.tokenId), kept);
  return kept[key];
}

/** Every entry for this token after `since` (oldest first), plus the runs/events it was built from. */
export function feedEntries(agent: AgentPrincipal, since: { at: string; id: string } | null, now = new Date()) {
  const runs = followedRuns(agent, now);
  const { byId } = agentItems(agent.user.id);
  const titleOf = (itemId: string) => byId.get(itemId)?.title ?? "(task)";
  const sinceIso = since ? new Date(Date.parse(since.at) - 1).toISOString() : undefined;
  const events = runs.length ? eventsAfter(agent.user.id, runs, sinceIso) : [];
  const runById = new Map(runs.map((r) => [r.id, r]));
  const out: (FeedEntry & { ord?: string })[] = [];

  for (const e of events) {
    // What this agent did itself (it started the run, answered a question) is not news to it.
    if (e.via === agent.via || e.type === "started") continue;
    const run = runById.get(e.runId)!;
    const base = { id: e.id, ord: e.ord, at: e.at, itemId: run.itemId, task: titleOf(run.itemId), ...(e.runRef ? { run: e.runRef } : {}) };
    if (e.type === "question") {
      if (e.payload.requesterTokenId !== agent.tokenId) continue;
      const choices = Array.isArray(e.payload.choices) ? (e.payload.choices as unknown[]).filter((c): c is string => typeof c === "string") : [];
      const text = typeof e.payload.text === "string" ? e.payload.text : e.summary;
      out.push({ ...base, kind: "question_for_you", text: one(text, 1000), questionId: e.id, ...(choices.length ? { choices } : {}) });
      continue;
    }
    const kind = KIND_OF[e.type];
    if (!kind) continue;
    const moment = typeof e.payload.moment === "string" ? `${e.payload.moment.replace("_", " ")}: ` : "";
    out.push({ ...base, kind, text: one(`${moment}${e.summary}`) || e.type });
  }

  // Owner decisions on followed tasks (raised by the task's agent), and owner answers to anything this agent asked.
  const firstStart = new Map<string, string>();
  for (const r of runs) if (!firstStart.has(r.itemId) || r.startedAt < firstStart.get(r.itemId)!) firstStart.set(r.itemId, r.startedAt);
  // No limit before filtering: an old decision on a followed task can be answered today.
  const decisions = listDecisionRows(agent.user.id, { limit: Number.MAX_SAFE_INTEGER }).filter(
    (d) => byId.has(d.itemId) && (d.raisedBy === agent.via || (firstStart.has(d.itemId) && d.createdAt >= firstStart.get(d.itemId)!)),
  );
  for (const d of decisions) {
    const base = {
      itemId: d.itemId,
      task: titleOf(d.itemId),
      decision: d.ref,
      ...(d.runId && runById.get(d.runId) ? { run: runRef(runById.get(d.runId)!.seq)! } : {}),
    };
    if (d.raisedBy !== agent.via)
      out.push({
        ...base,
        id: `dec:${d.id}:raised`,
        at: d.createdAt,
        kind: "owner_decision",
        text: one(d.question, 500),
        ...(d.choices.length ? { choices: d.choices } : {}),
      });
    if (d.answeredAt && d.answeredChoice && (d.state === "answered" || d.state === "defaulted"))
      out.push({
        ...base,
        id: `dec:${d.id}:answered`,
        at: d.answeredAt,
        kind: "owner_answered",
        text: one(`${d.state === "defaulted" ? "Defaulted" : "Owner answered"}: ${d.answeredChoice}`),
        answer: d.answeredChoice,
      });
  }

  // The task chat: paused on an owner approval, or its turn ended while the run still says it is working.
  for (const r of runs) {
    if (TERMINAL.includes(r.state) || !r.hermesSessionId) continue;
    const turn = latestTurn(agent.user.id, r.hermesSessionId, r.startedAt);
    if (!turn) continue;
    const live = liveOfRun(turn.status);
    const base = { itemId: r.itemId, task: titleOf(r.itemId), run: runRef(r.seq)! };
    if (turn.status === "waiting_for_approval" && turn.pendingApproval) {
      // The prompt's own identity and the first time the feed saw it: polling refreshes lastCheckedAt, so that is
      // not when it happened (it would turn a read approval unread again).
      const key = `appr:${turn.runId}:${approvalKey(turn)}`;
      out.push({ ...base, id: key, at: seenAt(agent, key, now), kind: "approval_needed", text: approvalText(turn)! });
    } else if ((live === "finished" || live === "failed") && turn.completedAt && r.updatedAt <= turn.startedAt) {
      out.push({
        ...base,
        id: `chat:${turn.runId}`,
        at: turn.completedAt,
        kind: "chat_idle",
        text:
          live === "failed"
            ? `The task chat's turn ${turn.status} and its agent did not report. Check it with jarvis_task_status.`
            : "The task chat went quiet without a report from its agent. Read its last reply with jarvis_task_status.",
      });
    }
  }

  return { entries: sortEntries(out.filter((e) => afterCursor(e, since))), runs, events };
}

function storedCursor(agent: AgentPrincipal, now: Date) {
  const s = getSetting<FeedState>(stateKey(agent.tokenId));
  return decodeCursor(s?.cursor) ?? { at: new Date(now.getTime() - FIRST_READ_HOURS * 3_600_000).toISOString(), id: "" };
}

/** Unread entries (after the stored cursor), most recent FEED_MAX. Read-only. */
export function unread(agent: AgentPrincipal, now = new Date()) {
  const { entries } = feedEntries(agent, storedCursor(agent, now), now);
  return { entries, more: false };
}

/**
 * Read the feed. `cursor` overrides the stored one (re-read); `peek` leaves the stored cursor where it was.
 * Otherwise the stored cursor moves to the last entry returned, so the next call (and the digest) only shows newer ones.
 */
export function readFeed(agent: AgentPrincipal, opts: { cursor?: string; peek?: boolean; limit?: number } = {}, now = new Date()) {
  let since = storedCursor(agent, now);
  if (opts.cursor !== undefined) {
    const c = decodeCursor(opts.cursor);
    if (!c) throw new HttpError(400, "cursor", "That cursor isn't one Atlas gave out");
    since = c;
  }
  const limit = Math.min(Math.max(opts.limit ?? FEED_MAX, 1), FEED_MAX);
  const { entries: all, runs } = feedEntries(agent, since, now);
  const page = all.slice(0, limit);
  const more = all.length > page.length;
  const last = page.at(-1);
  const next = last ? cursorAfter(last) : encodeCursor(since.at, since.id);
  if (!opts.peek && last) setSetting(stateKey(agent.tokenId), { cursor: next } satisfies FeedState);
  return {
    updates: page.map(({ ord: _ord, ...e }) => e),
    cursor: next,
    more,
    /** questions addressed to you that are still unanswered, whatever the cursor */
    openQuestions: openQuestions(agent, runs).map((q) => q.id),
    following: runs
      .filter((r) => !TERMINAL.includes(r.state))
      .map((r) => ({
        run: runRef(r.seq),
        itemId: r.itemId,
        worker: r.profile,
        state: r.state,
        stalled: isStalled({ state: r.state as AgentRunState, updatedAt: r.updatedAt, chatActiveAt: r.chatActiveAt }),
      })),
  };
}

/** Cheap pre-check for the digest: has this token ever started a run or raised a decision? */
export function followsAnything(agent: AgentPrincipal): boolean {
  const db = getDb();
  return !!(
    db
      .select({ id: R.id })
      .from(R)
      .where(and(eq(R.userId, agent.user.id), eq(R.tokenId, agent.tokenId)))
      .limit(1)
      .get() ??
    db
      .select({ id: schema.decisions.id })
      .from(schema.decisions)
      .where(and(eq(schema.decisions.userId, agent.user.id), eq(schema.decisions.raisedBy, agent.via)))
      .limit(1)
      .get()
  );
}

/** The runs on one item, newest first (for the status tool). */
export function runsOn(userId: string, itemId: string) {
  return getDb()
    .select()
    .from(R)
    .where(and(eq(R.userId, userId), eq(R.itemId, itemId)))
    .orderBy(desc(R.startedAt))
    .limit(5)
    .all();
}

export const __feedStateKey = stateKey;
