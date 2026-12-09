import "server-only";
import { and, eq, inArray, notInArray } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import type { CurrentUser } from "@/server/auth";
import { HttpError } from "@/server/http/errors";
import { listItems } from "@/server/work/store";
import { runTree } from "@/server/work/run-events";
import { TERMINAL_PHASES } from "@/lib/hermes";
import { sessionOfChat, sessionOfRun, type Session } from "@/lib/sessions";
import type { WorkItem } from "@/lib/work";

/**
 * The Sessions read model (lib/sessions.ts): coordinator runs plus chat turns in flight, mapped to one shape on
 * read. Nothing is written here; the runs and chats stay the record.
 */

type Tree = { byId: Map<string, WorkItem>; areaOf: (id: string) => { id: string; title: string } | null };

function tree(userId: string): Tree {
  const items = listItems(userId);
  const byId = new Map(items.map((i) => [i.id, i]));
  const areaOf = (id: string) => {
    let cur = byId.get(id);
    for (let guard = 0; cur?.parentId && guard < 50; guard++) cur = byId.get(cur.parentId);
    return cur && cur.parentId === null ? { id: cur.id, title: cur.title } : null;
  };
  return { byId, areaOf };
}

/** The task a chat belongs to: the task it is the primary chat of, else the task or area its conversation node sits under. */
function chatHome(
  t: Tree,
  sessionId: string,
): { task: { id: string; title: string } | null; area: { id: string; title: string } | null; title: string | null } {
  const items = [...t.byId.values()];
  const primary = items.find((i) => i.primarySessionId === sessionId && !i.archived);
  if (primary) return { task: { id: primary.id, title: primary.title }, area: t.areaOf(primary.id), title: primary.title };
  const node = items.find((i) => i.kind === "conversation" && i.sessionId === sessionId && !i.archived);
  if (!node) return { task: null, area: null, title: null };
  const parent = node.parentId ? t.byId.get(node.parentId) : undefined;
  const task = parent && parent.parentId !== null && parent.kind !== "area" ? { id: parent.id, title: parent.title } : null;
  return { task, area: t.areaOf(node.id), title: node.title };
}

export function listSessions(user: CurrentUser): Session[] {
  const db = getDb();
  const t = tree(user.id);
  const { runs } = runTree(user, [...t.byId.values()]);
  const ids = runs.map((r) => r.id);
  const extra = new Map(
    ids.length
      ? db
          .select({ id: schema.agentRuns.id, tokenId: schema.agentRuns.tokenId, hermesSessionId: schema.agentRuns.hermesSessionId })
          .from(schema.agentRuns)
          .where(and(eq(schema.agentRuns.userId, user.id), inArray(schema.agentRuns.id, ids)))
          .all()
          .map((r) => [r.id, r])
      : [],
  );
  const tokenIds = [...new Set([...extra.values()].flatMap((r) => (r.tokenId ? [r.tokenId] : [])))];
  const tokens = new Map(
    tokenIds.length
      ? db
          .select({ id: schema.agentTokens.id, name: schema.agentTokens.name })
          .from(schema.agentTokens)
          .where(and(eq(schema.agentTokens.userId, user.id), inArray(schema.agentTokens.id, tokenIds)))
          .all()
          .map((r) => [r.id, r.name])
      : [],
  );
  const open = db
    .select({ seq: schema.decisions.seq, runId: schema.decisions.runId, question: schema.decisions.question, createdAt: schema.decisions.createdAt })
    .from(schema.decisions)
    .where(and(eq(schema.decisions.userId, user.id), eq(schema.decisions.state, "open")))
    .all()
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const decisionOf = new Map<string, { ref: string; question: string }>();
  for (const d of open) if (d.runId && !decisionOf.has(d.runId)) decisionOf.set(d.runId, { ref: `D-${d.seq}`, question: d.question });
  const chats = db
    .select()
    .from(schema.runs)
    .where(and(eq(schema.runs.userId, user.id), notInArray(schema.runs.status, TERMINAL_PHASES)))
    .all();
  const approvalIn = new Set(chats.filter((c) => c.status === "waiting_for_approval").map((c) => c.sessionId));

  const out: Session[] = [];
  const runChats = new Set<string>();
  for (const r of runs) {
    const item = t.byId.get(r.itemId);
    if (!item) continue;
    const x = extra.get(r.id);
    const live = r.state === "running" || r.state === "waiting";
    if (x?.hermesSessionId && live) runChats.add(x.hermesSessionId);
    out.push(
      sessionOfRun({
        ref: r.ref,
        title: r.title,
        state: r.state,
        stalled: r.stalled,
        summary: r.summary,
        prUrl: r.prUrl,
        item,
        area: t.areaOf(item.id),
        profile: r.profile,
        tokenId: x?.tokenId ?? null,
        tokenName: x?.tokenId ? (tokens.get(x.tokenId) ?? null) : null,
        hermesSessionId: x?.hermesSessionId ?? null,
        lastEvent: r.lastEvent?.summary ?? null,
        decision: decisionOf.get(r.id) ?? null,
        approval: live && !!x?.hermesSessionId && approvalIn.has(x.hermesSessionId),
        startedAt: r.startedAt,
        updatedAt: r.updatedAt,
        finishedAt: r.finishedAt,
        parentRef: r.parentRef,
        // A run started on an area or a loose conversation counts as the task's once its conversation is filed there.
        filedUnder: x?.hermesSessionId ? chatHome(t, x.hermesSessionId).task : null,
      }),
    );
  }
  // A chat turn that is a live run's own chat is that run's session already.
  for (const c of chats) {
    if (runChats.has(c.sessionId)) continue;
    const home = chatHome(t, c.sessionId);
    const s = sessionOfChat({
      runId: c.runId,
      sessionId: c.sessionId,
      status: c.status,
      profile: c.hermesProfile,
      title: home.title,
      inputPreview: c.inputPreview,
      task: home.task,
      area: home.area,
      startedAt: c.startedAt,
      updatedAt: c.lastCheckedAt ?? c.startedAt,
    });
    if (s) out.push(s);
  }
  return out.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export function getSession(user: CurrentUser, id: string): Session {
  const found = listSessions(user).find((s) => s.id === id);
  if (!found) throw new HttpError(404, "not_found", "No session with that reference");
  return found;
}

/** One task's sessions, with those of every task inside it (a project shows what runs under it). */
export function sessionsOfTask(user: CurrentUser, taskId: string, sessions: readonly Session[] = listSessions(user)): Session[] {
  const items = listItems(user.id);
  if (!items.some((i) => i.id === taskId)) throw new HttpError(404, "not_found", "No task with that id");
  const inside = new Set([taskId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const i of items)
      if (i.parentId && inside.has(i.parentId) && !inside.has(i.id)) {
        inside.add(i.id);
        grew = true;
      }
  }
  return sessions.filter((s) => s.task && inside.has(s.task.id));
}
