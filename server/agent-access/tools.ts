import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { quickActionInput } from "@/lib/quick-actions";

import { propose as proposeQuickAction } from "@/server/quick-actions";
import { getDb, schema } from "@/server/db";
import { newId } from "@/server/crypto";
import { HttpError } from "@/server/http/errors";
import { audit } from "@/server/audit";
import { agentItems, visible } from "./visibility";
import { addLink, conversationNodes, createItem, updateItem, type OpOut } from "@/server/work/store";
import { canHaveChat } from "@/lib/task-chat";
import { taskChatHref } from "@/lib/task-threads";
import { knownAgents, knownPeople } from "@/server/work/tags";
import { validateAssignee } from "@/lib/item-tags";
import { listActivity } from "@/server/work/activity";
import { fileConversation } from "@/server/work/conversations";
import { noteIndexedSession } from "@/server/work/conversation-index";
import { adoptSession } from "@/integrations/hermes/service";
import { getAgentSettings } from "@/server/agents/routing";
import { AGENT_RUN_STATES, isStalled, parseRunChildren, type AgentRunState } from "@/lib/agent-runs";
import { STATUS_LABELS, WORK_STATUSES, isContainer, parseGithubUrl, type WorkItem } from "@/lib/work";
import type { AgentScope } from "@/lib/agent-access";
import type { AgentPrincipal } from "./tokens";
import { registerAgentRun } from "@/server/work/registered-runs";
import { buildDeviceProposal } from "./ha-proposals";
import { DECISION_STATES, raiseSchema } from "@/lib/cw-decisions";
import { findDecision, listDecisionRows, raiseDecision, withdrawDecision } from "@/server/work/decision-store";
import { RUN_TOOLS } from "./run-tools";
import { TASK_TOOLS } from "./task-tools";
import { TODO_TOOLS } from "./todo-tools";
import { FEED_TOOLS } from "./feed-tools";
import { APPROVAL_TOOLS } from "./approval-tools";
import { lockSchema, pipelineSchema, runRef, runStepsSchema } from "@/lib/cw-runs";
import { ensureRunSeqs, recordRunTransition, resolveRun, runIdentifier, setRunSteps } from "@/server/work/run-events";
import { noteRunProgress } from "@/server/notifications/live-progress";
import { agentSettle } from "./settle";

/**
 * Atlas MCP tools (docs/agent-tools.md). Every tool:
 * - needs a scope; AI-excluded areas (and everything under them) are invisible —
 *   an id there answers "not found", exactly like an id that doesn't exist;
 * - validates its input with zod (strict, size-capped);
 * - writes through the normal store functions inside withVia("agent:<profile>") (mcp.ts), so
 *   every change is in Activity "by @profile", audit_log, and undoable from Activity;
 * - never archives, moves, splits, merges or deletes: those become a Needs-you proposal;
 * - settles only through jarvis_settle / jarvis_run_update settle:true (D-66, ./settle.ts): the agent's own,
 *   verifiably finished work, with a summary and evidence, no open decisions, undoable by the owner.
 */

const id = z.string().trim().min(1).max(64);
const text = (max: number) => z.string().trim().max(max);
/** Hermes session / delegation ids: opaque handles, never fetched. */
const handle = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[\w.:@\-/]+$/, "letters, digits and . : @ - / _ only");
/** A transcript path on the agent's host: shown as copyable text only (Atlas never opens it). */
const pathText = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .regex(/^[^\u0000-\u001f\u007f]+$/, "no control characters");

/** Statuses jarvis_update_item may set. Abandoning / superseding is the owner's call; settling has its own tool (jarvis_settle). */
export const AGENT_STATUSES = WORK_STATUSES.filter((s) => s !== "settled" && s !== "abandoned" && s !== "superseded");
const REFUSED_STATUSES = new Set(["settled", "abandoned", "superseded"]);

export const DESTRUCTIVE_OPS = ["settle", "archive", "move", "split", "merge", "delete", "abandon", "supersede"] as const;

type Ctx = { agent: AgentPrincipal; correlationId: string };

export type ToolDef<S extends z.ZodType = z.ZodType> = {
  name: string;
  description: string;
  scope: AgentScope;
  input: S;
  run: (args: z.infer<S>, ctx: Ctx) => unknown | Promise<unknown>;
};

const tool = <S extends z.ZodType>(t: ToolDef<S>) => t as unknown as ToolDef;

// --- visibility -----------------------------------------------------------------------------

export { agentItems, visible };

const brief = (i: WorkItem) => ({
  id: i.id,
  kind: i.kind,
  title: i.title,
  status: i.status,
  nextAction: i.nextAction || undefined,
  assignee: i.assignee ?? undefined,
  tags: i.tags.length ? i.tags : undefined,
  decision: i.decision ? i.decision.question : undefined,
});

const CLOSED = new Set(["settled", "abandoned", "superseded"]);

/** Shared owner-change proposal path. Never performs the requested operation. */
export function requestOwnerChange(
  agent: AgentPrincipal,
  input: { itemId: string; op: (typeof DESTRUCTIVE_OPS)[number]; reason: string; targetId?: string; detail?: string },
  correlationId: string,
  choices = ["Do it", "Not now"],
) {
  const { itemId, op, reason, targetId, detail } = input;
  const cur = visible(agent.user.id, itemId);
  if (cur.decision) throw new HttpError(409, "decision_open", "That item already has an open decision; wait for the owner's answer");
  const target = targetId ? visible(agent.user.id, targetId) : null;
  const what = `${op}${target ? ` → “${target.title}”` : ""}`;
  const item = updateItem(
    agent.user,
    itemId,
    { decision: { question: `@${agent.profile} proposes: ${what}. ${reason}`.slice(0, 500), choices, ...(detail ? { detail } : {}) } },
    correlationId,
    undefined,
    { decisionRisk: ["destructive"] },
  );
  return { item: brief(item), proposed: op, note: "The owner decides in Needs you; nothing was changed." };
}

/** A run of this owner by id or "R-n" (404 otherwise). */
function resolveRunId(userId: string, ref: string): string {
  const m = /^R-([1-9]\d{0,8})$/.exec(ref.trim());
  const row = getDb()
    .select({ id: schema.agentRuns.id })
    .from(schema.agentRuns)
    .where(and(eq(schema.agentRuns.userId, userId), m ? eq(schema.agentRuns.seq, Number(m[1])) : eq(schema.agentRuns.id, ref.trim())))
    .get();
  if (!row) throw new HttpError(404, "not_found", "No run with that id");
  return row.id;
}

// --- tools ----------------------------------------------------------------------------------

export const TOOLS: ToolDef[] = [
  ...APPROVAL_TOOLS,
  tool({
    name: "jarvis_add_quick_action",
    description: "Propose a saved coordinator prompt. Never activates or sends it; the owner must tap Add. AI-excluded areas are refused.",
    scope: "work.write",
    input: quickActionInput.omit({ pinned: true }),
    run: (input, { agent }) => {
      if (input.scope?.startsWith("area:")) {
        const area = visible(agent.user.id, input.scope.slice(5));
        if (area.kind !== "area") throw new HttpError(404, "not_found", "That area isn't available to agents");
      }

      const { action } = proposeQuickAction(agent.user.id, agent.profile, input);
      return { proposed: true, id: action.id, note: "The owner must tap Add" };
    },
  }),
  tool({
    name: "jarvis_tree",
    description:
      "List the owner's areas → projects → items (status, next action, assignee, open decision). Optional areaId to start from one area or project; depth 1–4 (default 3). Closed items are left out unless includeClosed. AI-excluded areas are never listed. Never include credentials or full account numbers.",
    scope: "work.read",
    input: z.object({ areaId: id.optional(), depth: z.number().int().min(1).max(4).optional(), includeClosed: z.boolean().optional() }).strict(),
    run: ({ areaId, depth = 3, includeClosed = false }, { agent }) => {
      const { items } = agentItems(agent.user.id);
      const kids = new Map<string | null, WorkItem[]>();
      for (const i of items) {
        if (i.kind === "conversation") continue;
        if (!includeClosed && CLOSED.has(i.status) && !isContainer(i)) continue;
        kids.set(i.parentId, [...(kids.get(i.parentId) ?? []), i]);
      }
      let budget = 400;
      const walk = (parent: string | null, d: number): unknown[] =>
        (kids.get(parent) ?? [])
          .sort((a, b) => a.sortOrder - b.sortOrder)
          .flatMap((i) => {
            if (budget-- <= 0) return [];
            const children = d < depth ? walk(i.id, d + 1) : [];
            const more = d >= depth ? (kids.get(i.id)?.length ?? 0) : 0;
            return [{ ...brief(i), ...(children.length ? { children } : {}), ...(more ? { moreChildren: more } : {}) }];
          });
      if (areaId) visible(agent.user.id, areaId);
      return { nodes: walk(areaId ?? null, 1), truncated: budget < 0 };
    },
  }),
  tool({
    name: "jarvis_search",
    description: "Find items by words in the title, next action or summary. Returns up to 25 matches with their path.",
    scope: "work.read",
    input: z.object({ q: text(200).min(1) }).strict(),
    run: ({ q }, { agent }) => {
      const { items, byId } = agentItems(agent.user.id);
      const words = q.toLowerCase().split(/\s+/).filter(Boolean);
      const path = (i: WorkItem) => {
        const out: string[] = [];
        for (let p = i.parentId ? byId.get(i.parentId) : undefined, n = 0; p && n < 10; p = p.parentId ? byId.get(p.parentId) : undefined, n++)
          out.unshift(p.title);
        return out.join(" › ");
      };
      const hits = items
        .filter((i) => i.kind !== "conversation")
        .filter((i) => {
          const hay = `${i.title} ${i.nextAction} ${i.summary}`.toLowerCase();
          return words.every((w) => hay.includes(w));
        })
        .slice(0, 25);
      return { items: hits.map((i) => ({ ...brief(i), path: path(i) })) };
    },
  }),
  tool({
    name: "jarvis_get_item",
    description: "One item: fields, summary, children, links (PRs, issues, URLs), open decision, agent runs and the last 10 activity rows.",
    scope: "work.read",
    input: z.object({ id }).strict(),
    run: ({ id: itemId }, { agent }) => {
      const i = visible(agent.user.id, itemId);
      const { items } = agentItems(agent.user.id);
      const links = getDb()
        .select({
          kind: schema.workLinks.kind,
          title: schema.workLinks.title,
          url: schema.workLinks.url,
          targetId: schema.workLinks.targetId,
          state: schema.workLinks.externalState,
        })
        .from(schema.workLinks)
        .where(eq(schema.workLinks.itemId, i.id))
        .all();
      const runs = getDb()
        .select()
        .from(schema.agentRuns)
        .where(and(eq(schema.agentRuns.userId, agent.user.id), eq(schema.agentRuns.itemId, i.id)))
        .orderBy(desc(schema.agentRuns.updatedAt))
        .limit(10)
        .all()
        .map((r) => ({
          runId: r.id,
          title: r.title,
          profile: r.profile,
          state: r.state,
          stalled: isStalled({ state: r.state as AgentRunState, updatedAt: r.updatedAt, chatActiveAt: r.chatActiveAt }),
          summary: r.summary,
          prUrl: r.prUrl,
          hermesSessionId: r.hermesSessionId,
          delegationId: r.delegationId,
          transcriptPath: r.transcriptPath,
          children: parseRunChildren(r.childrenJson),
          updatedAt: r.updatedAt,
        }));
      const activity = listActivity(agent.user, { item: i.id, limit: 10 }).items.map((a) => ({
        at: a.at,
        actor: a.via ? `@${a.via}` : a.actor.name,
        verb: a.verb,
        detail: a.detail,
      }));
      return {
        item: {
          ...brief(i),
          parentId: i.parentId,
          summary: i.summary,
          startDate: i.startDate,
          targetDate: i.targetDate,
          updatedAt: i.updatedAt,
          statusLabel: STATUS_LABELS[i.status],
        },
        decision: i.decision,
        children: items.filter((c) => c.parentId === i.id && c.kind !== "conversation").map(brief),
        links,
        agentRuns: runs,
        activity,
      };
    },
  }),
  tool({
    name: "jarvis_create_item",
    description:
      "Create an item under a parent (area, project or item). kind: project | thread | investigation | note (default thread). Agents can't create areas. Returns href for a task: link it in your reply as [title](href) and Atlas shows it as a chip into the task's chat. Undoable by the owner from Activity.",
    scope: "work.write",
    input: z
      .object({
        parentId: id,
        title: text(200).min(1),
        kind: z.enum(["project", "thread", "investigation", "note"]).optional(),
        summary: text(8000).optional(),
        nextAction: text(500).optional(),
        assignee: text(120).optional(),
      })
      .strict(),
    run: ({ parentId, title, kind = "thread", summary, nextAction, assignee }, { agent, correlationId }) => {
      const parent = visible(agent.user.id, parentId);
      if (parent.kind === "note" || parent.kind === "conversation") throw new HttpError(400, "bad_parent", "Notes and conversations can't hold items");
      // Validate the assignee first so a rejected one never leaves a committed item behind.
      if (assignee) {
        const a = validateAssignee(assignee, { agents: knownAgents(), people: knownPeople().map((p) => p.id) });
        if (!a.ok) throw new HttpError(400, "assignee", a.error);
      }
      const out: OpOut = {};
      let item = createItem(agent.user, { parentId, kind, title, summary, nextAction }, correlationId, out);
      if (assignee) item = updateItem(agent.user, item.id, { assignee }, correlationId);
      // A task's chat link, for the reply: Atlas shows it as a chip that opens the task's chat.
      return { item: brief(item), ...(canHaveChat(item) ? { href: taskChatHref(item.id) } : {}), undoOpId: out.op?.id ?? null };
    },
  }),
  tool({
    name: "jarvis_update_item",
    description:
      'Update an item: title, summary, nextAction, status, reason (for the status change), assignee ("agent:<profile>" | null), tags, startDate/targetDate (YYYY-MM-DD). Partial. Status settled is refused here: settle your own finished work with jarvis_settle. Abandoning or superseding is the owner\'s — use jarvis_request_change.',
    scope: "work.write",
    input: z
      .object({
        id,
        title: text(200).min(1).optional(),
        summary: text(8000).optional(),
        nextAction: text(500).optional(),
        status: z.enum(WORK_STATUSES).optional(),
        reason: text(500).optional(),
        assignee: text(120).nullable().optional(),
        tags: z.array(text(64)).max(20).optional(),
        startDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable()
          .optional(),
        targetDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable()
          .optional(),
      })
      .strict(),
    run: ({ id: itemId, ...patch }, { agent, correlationId }) => {
      if (patch.status === "settled")
        throw new HttpError(
          403,
          "use_settle",
          "Settle your own finished work with jarvis_settle (summary + evidence); otherwise propose it with jarvis_request_change.",
        );
      if (patch.status && REFUSED_STATUSES.has(patch.status))
        throw new HttpError(403, "owner_only", `Only the owner can mark work ${STATUS_LABELS[patch.status]}. Use jarvis_request_change to propose it.`);
      const cur = visible(agent.user.id, itemId);
      if (cur.status === "settled" && patch.status) throw new HttpError(403, "owner_only", "Settled work is the owner's to reopen. Use jarvis_request_change.");
      if (!Object.values(patch).some((v) => v !== undefined)) throw new HttpError(400, "empty", "Nothing to update");
      const out: OpOut = {};
      const item = updateItem(agent.user, itemId, patch, correlationId, out);
      return { item: brief(item), undoOpId: out.op?.id ?? null };
    },
  }),
  tool({
    name: "jarvis_add_note",
    description: "Add a note (a note item with a body) under an item, e.g. a progress note or findings. Undoable.",
    scope: "work.write",
    input: z.object({ itemId: id, title: text(200).min(1), body: text(8000).optional() }).strict(),
    run: ({ itemId, title, body }, { agent, correlationId }) => {
      const parent = visible(agent.user.id, itemId);
      if (parent.kind === "note" || parent.kind === "conversation")
        throw new HttpError(400, "bad_parent", "Add the note to the item, not to a note or conversation");
      const out: OpOut = {};
      const item = createItem(agent.user, { parentId: itemId, kind: "note", title, summary: body }, correlationId, out);
      return { item: brief(item), undoOpId: out.op?.id ?? null };
    },
  }),
  tool({
    name: "jarvis_link",
    description: "Link a GitHub PR or issue URL, or an https URL (e.g. an artifacts board), to an item. Atlas doesn't fetch the URL.",
    scope: "work.write",
    input: z.object({ itemId: id, url: z.string().trim().max(2000), title: text(300).optional(), kind: z.enum(["pr", "issue", "url"]).optional() }).strict(),
    run: async ({ itemId, url, title, kind }, { agent, correlationId }) => {
      visible(agent.user.id, itemId);
      const gh = parseGithubUrl(url);
      const resolved = kind ?? (gh ? (gh.kind === "pull" ? "pr" : "issue") : "url");
      if (resolved === "url" && !/^https:\/\//i.test(url)) throw new HttpError(400, "url", "Only https URLs can be linked");
      const link = await addLink(
        agent.user,
        itemId,
        { kind: resolved === "pr" ? "github_pr" : resolved === "issue" ? "github_issue" : "url", url, ...(title ? { title } : {}) },
        correlationId,
      );
      return { link: { id: link.id, kind: link.kind, title: link.title, url: link.url } };
    },
  }),
  tool({
    name: "jarvis_raise_decision",
    description:
      "Ask the owner a decision on an item; it shows once in Needs you as a stable D-n card (refer to it by D-n, never re-list it in chat). Several can be open per item. Up to 6 one-tap choices plus optional: recommended (one of the choices), risk flags (permission | credential | device | money | destructive | public), a context pack {why, facts[{label,value}], options[{choice,effect}], evidence[{kind,label,url?,text?}], unblocks[]}, the raising runId (id or R-n), and for LOW-RISK reversible decisions only a defaultChoice + expiresAt (10 min–30 days ahead) that applies if the owner doesn't answer (never allowed with a risk flag). supersedes: a D-n you raised earlier that this one replaces. Agents can never answer decisions. Returns ref (D-n).",
    scope: "decisions.write",
    input: raiseSchema.extend({ itemId: id, supersedes: z.string().trim().max(20).optional() }).strict(),
    run: ({ itemId, runId, ...rest }, { agent, correlationId }) => {
      const cur = visible(agent.user.id, itemId);
      if (cur.kind === "conversation") throw new HttpError(400, "decision_kind", "Ask on the work item, not the conversation");
      // The superseded decision's item must be visible too (archived / AI-excluded subtrees answer not_found).
      if (rest.supersedes) {
        const old = findDecision(getDb(), agent.user.id, rest.supersedes);
        if (!old) throw new HttpError(404, "not_found", "No decision with that id");
        visible(agent.user.id, old.itemId);
      }
      const run = runId ? resolveRunId(agent.user.id, runId) : undefined;
      const d = raiseDecision(agent.user.id, itemId, { ...rest, ...(run ? { runId: run } : {}) }, { raisedBy: agent.via, correlationId });
      return { ref: d.ref, decisionId: d.id, state: d.state, item: brief(agentItems(agent.user.id).byId.get(itemId) ?? cur) };
    },
  }),
  tool({
    name: "jarvis_supersede_decision",
    description:
      "Close a decision YOU raised that no longer applies: with replacement (same fields as jarvis_raise_decision minus itemId) it becomes superseded by the new D-n; without one it is withdrawn. Only decisions this agent raised; answered ones stay answered.",
    scope: "decisions.write",
    input: z.object({ ref: z.string().trim().min(1).max(64), reason: text(500).min(1), replacement: raiseSchema.optional() }).strict(),
    run: ({ ref, reason, replacement }, { agent, correlationId }) => {
      const row = findDecision(getDb(), agent.user.id, ref);
      if (!row) throw new HttpError(404, "not_found", "No decision with that id");
      visible(agent.user.id, row.itemId);
      if (!replacement) return { withdrawn: withdrawDecision(agent.user.id, ref, agent.via, reason, correlationId).ref };
      const run = replacement.runId ? resolveRunId(agent.user.id, replacement.runId) : undefined;
      const d = raiseDecision(
        agent.user.id,
        row.itemId,
        { ...replacement, ...(run ? { runId: run } : {}), supersedes: ref },
        { raisedBy: agent.via, correlationId },
      );
      return { superseded: ref, ref: d.ref, decisionId: d.id };
    },
  }),
  tool({
    name: "jarvis_settle",
    description:
      'Settle an item YOUR work finished (owner decision D-66). Only when the work is verifiably complete: the PR is merged or the change is live, and you checked it. Needs a one-line completion summary and evidence (prUrl, verification result and/or note). Works only on an item your run is on (jarvis_run_start, or a task you started), never on another agent\'s item, an area where only the owner settles, or an item with an open decision, open child items or failing validations. Pass your runId when you have one. The owner sees it in Activity and Today ("Settled by @you") and can undo it in one tap for 7 days. Refused (403 self_settle_off) when the owner turned agent settling off: then propose it with jarvis_request_change. Returns {itemId, status, from, runRef, undoOpId}.',
    scope: "work.write",
    input: z
      .object({
        itemId: id,
        runId: runIdentifier.optional(),
        summary: text(500).min(1),
        evidence: z.object({ prUrl: z.string().trim().max(500).optional(), verification: text(1000).optional(), note: text(1000).optional() }).strict(),
      })
      .strict(),
    run: ({ itemId, runId, summary, evidence }, { agent, correlationId }) => {
      ensureRunSeqs(agent.user.id);
      return agentSettle(agent, { itemId, runId, summary, evidence }, correlationId);
    },
  }),
  tool({
    name: "jarvis_request_change",
    description:
      "Propose a change only the owner may make (archive, move, split, merge, delete, abandon, supersede), or a settle you may not do yourself (another agent's item, an area where only the owner settles, agent settling turned off). Nothing changes: it becomes a Needs-you decision the owner acts on.",
    scope: "decisions.write",
    input: z.object({ itemId: id, op: z.enum(DESTRUCTIVE_OPS), reason: text(500).min(1), targetId: id.optional() }).strict(),
    run: ({ itemId, op, reason, targetId }, { agent, correlationId }) => {
      return requestOwnerChange(agent, { itemId, op, reason, targetId }, correlationId);
    },
  }),
  tool({
    name: "jarvis_list_decisions",
    description:
      "The owner's decisions (D-n), newest first. Default: open ones. state: open | answered | defaulted | superseded | deferred | withdrawn | all; since (ISO) = changed since. Use it to learn answers (answeredChoice) instead of re-asking or re-listing decisions in chat.",
    scope: "work.read",
    input: z
      .object({ state: z.enum([...DECISION_STATES, "all"]).optional(), since: z.string().datetime({ offset: true }).optional(), itemId: id.optional() })
      .strict(),
    run: ({ state = "open", since, itemId }, { agent }) => {
      const { byId } = agentItems(agent.user.id);
      if (itemId) visible(agent.user.id, itemId);
      const rows = listDecisionRows(agent.user.id, {
        ...(state === "all" ? {} : { states: [state] }),
        ...(since ? { since: new Date(since).toISOString() } : {}),
        ...(itemId ? { itemIds: [itemId] } : {}),
      }).filter((d) => byId.has(d.itemId));
      return {
        decisions: rows.slice(0, 50).map((d) => ({
          ref: d.ref,
          itemId: d.itemId,
          title: byId.get(d.itemId)!.title,
          question: d.question,
          choices: d.choices,
          recommended: d.recommended ?? undefined,
          risk: d.risk.length ? d.risk : undefined,
          state: d.state,
          answeredChoice: d.answeredChoice ?? undefined,
          answeredAt: d.answeredAt ?? undefined,
          defaultChoice: d.defaultChoice ?? undefined,
          expiresAt: d.expiresAt ?? undefined,
          supersededBy: d.supersededBy ?? undefined,
          raisedBy: d.raisedBy,
          askedAt: d.createdAt,
        })),
      };
    },
  }),
  tool({
    name: "jarvis_file_conversation",
    description:
      "File one of this agent's own Hermes conversations (by session id, on this token's profile) under an item or area so it shows in Atlas. Hidden, Bot Chat and sub-agent sessions are refused.",
    scope: "conversations.file",
    input: z.object({ sessionId: z.string().trim().min(1).max(200), itemId: id }).strict(),
    run: async ({ sessionId, itemId }, { agent, correlationId }) => {
      visible(agent.user.id, itemId);
      // A conversation already filed somewhere agents can't see (AI-excluded) stays put.
      const existing = conversationNodes(agent.user.id).get(sessionId);
      if (existing) visible(agent.user.id, existing.id);
      const profile = agent.profile === "default" ? null : agent.profile;
      if (profile && !getAgentSettings().routes.some((r) => r.profile === profile))
        throw new HttpError(400, "unknown_profile", "This agent's profile has no route in Settings → Agents");
      const adopted = await adoptSession(agent.user, { profile, sessionId }, correlationId);
      try {
        noteIndexedSession(agent.user.id, adopted.session);
      } catch {
        // cache only
      }
      const res = await fileConversation(agent.user, { sessionId, itemId }, correlationId);
      return { conversationItemId: res.item.id, filedUnder: res.itemId };
    },
  }),
  tool({
    name: "jarvis_run_start",
    description:
      "Register an agent run on a work item. Pass delegationId (your delegate_task/batch id) for idempotent retries, plus hermesSessionId/transcriptPath when known. Optional parentRunId accepts an owner's run id or R-n reference. Optional steps = your plan, ≤ 20 short steps [{title, state: pending|running|done|skipped|failed}]: the owner's phone shows it as a live card (Step 2 of 5 + the current step), so keep titles short and in plain words. Heartbeat at least every 30 min. Returns {runId, ref, existing?}.",
    scope: "runs.write",
    input: z
      .object({
        itemId: id,
        title: text(200).min(1),
        hermesSessionId: handle.optional(),
        delegationId: handle.optional(),
        transcriptPath: pathText.optional(),
        parentRunId: runIdentifier.optional(),
        steps: runStepsSchema.optional(),
      })
      .strict(),
    run: ({ itemId, title, hermesSessionId, delegationId, transcriptPath, parentRunId, steps }, { agent, correlationId }) => {
      const item = visible(agent.user.id, itemId);
      if (item.parentId === null || item.kind === "conversation")
        throw new HttpError(400, "bad_item", "Record runs on a project or item, not an area or conversation");
      if (parentRunId) {
        ensureRunSeqs(agent.user.id);
        visible(agent.user.id, resolveRun(agent.user.id, parentRunId).itemId);
      }
      const started = registerAgentRun(
        agent.user,
        agent.profile,
        { itemId, title, hermesSessionId, delegationId, transcriptPath, parentRunId },
        correlationId,
        agent.tokenId,
      );
      if (steps !== undefined) setRunSteps(started.runId, steps);
      return started;
    },
  }),
  tool({
    name: "jarvis_run_update",
    description:
      "Update your own run (id or R-n): state running | waiting | done | failed | interrupted, summary, PR URL, hermesSessionId/transcriptPath, children, pipeline, lock (null clears), steps (your whole plan again, each step's state; mark the one you are on running: the owner's phone card follows it). Every update is a heartbeat. Interrupted is not terminal; running resumes it. Lifecycle events are recorded once per transition; done/failed also posts to Activity. With state done and settle {summary, evidence} it also settles the run's item when the work is verifiably complete (same rules as jarvis_settle); a refused settle leaves the run done and returns settle.ok false with the reason. Returns {runId, ref, state, settle?}.",
    scope: "runs.write",
    input: z
      .object({
        runId: runIdentifier,
        state: z.enum(AGENT_RUN_STATES),
        pipeline: pipelineSchema.optional(),
        lock: lockSchema.nullable().optional(),
        summary: text(2000).optional(),
        prUrl: z.string().trim().max(500).optional(),
        hermesSessionId: handle.optional(),
        transcriptPath: pathText.optional(),
        children: z
          .array(z.object({ title: text(200).min(1), state: z.enum(AGENT_RUN_STATES), summary: text(1000).optional() }).strict())
          .max(20)
          .optional(),
        steps: runStepsSchema.optional(),
        settle: z
          .object({
            summary: text(500).min(1),
            evidence: z.object({ prUrl: z.string().trim().max(500).optional(), verification: text(1000).optional(), note: text(1000).optional() }).strict(),
          })
          .strict()
          .optional(),
      })
      .strict(),
    run: ({ runId: identifier, state, summary, prUrl, hermesSessionId, transcriptPath, children, pipeline, lock, steps, settle }, { agent, correlationId }) => {
      if (settle && state !== "done") throw new HttpError(400, "settle_state", "settle only goes with state done");
      const db = getDb();
      ensureRunSeqs(agent.user.id);
      let pr: string | null | undefined;
      if (prUrl !== undefined) {
        const gh = parseGithubUrl(prUrl);
        if (!gh || gh.kind !== "pull") throw new HttpError(400, "pr_url", "prUrl must be a GitHub pull request URL");
        pr = gh.url;
      }
      const at = new Date().toISOString();
      const terminal = state === "done" || state === "failed";
      const result = db.transaction(
        (tx) => {
          const run = resolveRun(agent.user.id, identifier, tx);
          const runId = run.id;
          if (run.profile !== agent.profile) throw new HttpError(404, "not_found", "No run with that id for this agent");
          visible(agent.user.id, run.itemId);
          tx.update(schema.agentRuns)
            .set({
              state,
              updatedAt: at,
              interruptedAt: state === "interrupted" ? (run.interruptedAt ?? at) : null,
              ...(pipeline !== undefined ? { pipelineJson: JSON.stringify(pipeline) } : {}),
              ...(steps !== undefined ? { stepsJson: JSON.stringify(steps) } : {}),
              ...(lock !== undefined ? { lockJson: lock === null ? null : JSON.stringify(lock) } : {}),
              ...(summary !== undefined ? { summary } : {}),
              ...(pr !== undefined ? { prUrl: pr } : {}),
              ...(hermesSessionId !== undefined ? { hermesSessionId } : {}),
              ...(transcriptPath !== undefined ? { transcriptPath } : {}),
              ...(children !== undefined ? { childrenJson: JSON.stringify(children) } : {}),
              finishedAt: terminal ? at : null,
            })
            .where(eq(schema.agentRuns.id, runId))
            .run();
          if (terminal && run.state !== state)
            tx.insert(schema.workEvents)
              .values({
                id: newId(),
                itemId: run.itemId,
                actor: agent.user.id,
                kind: "agent_run",
                reason: `agent run ${state === "done" ? "finished" : "failed"}: ${run.title}`,
                via: agent.via,
                at,
              })
              .run();
          recordRunTransition(tx, run, state, summary, agent.via);
          return { runId, ref: runRef(run.seq)!, state };
        },
        { behavior: "immediate" },
      );
      noteRunProgress(result.runId);
      audit({ actor: agent.via, action: "agent.run_update", source: "agent", sourceRecord: result.runId, result: "ok", correlationId, detail: { state } });
      if (!settle) return result;
      const finished = resolveRun(agent.user.id, result.runId);
      // The run's PR (this update's or an earlier one) counts as evidence too.
      const runPr = pr ?? finished.prUrl ?? undefined;
      try {
        const settled = agentSettle(
          agent,
          { itemId: finished.itemId, runId: result.runId, summary: settle.summary, evidence: { ...(runPr ? { prUrl: runPr } : {}), ...settle.evidence } },
          correlationId,
        );
        return { ...result, settle: { ok: true, ...settled } };
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        return { ...result, settle: { ok: false, code: e.code, message: e.message } };
      }
    },
  }),
  tool({
    name: "jarvis_propose_device_change",
    description:
      "Propose a Home Assistant device change (light, switch, fan, climate, media, scene, script, vacuum, cover/garage, lock, alarm). Nothing is operated: it becomes a Needs-you decision on the item and the owner confirms it on the House page (locks, alarm and opening a garage are high-risk and need an explicit confirm). One open decision per item.",
    scope: "decisions.write",
    input: z
      .object({
        itemId: id,
        entityId: z.string().regex(/^[a-z_]+\.[a-z0-9_]+$/),
        service: z.string().regex(/^[a-z_]{2,40}$/),
        data: z.record(z.string().max(40), z.union([z.string().max(40), z.number()])).optional(),
        reason: text(300).min(1),
      })
      .strict(),
    run: ({ itemId, entityId, service, data, reason }, { agent, correlationId }) => {
      const cur = visible(agent.user.id, itemId);
      if (cur.kind === "conversation") throw new HttpError(400, "decision_kind", "Ask on the work item, not the conversation");
      if (cur.decision) throw new HttpError(409, "decision_open", "That item already has an open decision; wait for the owner's answer");
      const p = buildDeviceProposal({ entityId, service, data, reason }, agent.profile, agent.via, correlationId);
      const item = updateItem(agent.user, itemId, { decision: { question: p.question, choices: p.choices } }, correlationId, undefined, {
        decisionAction: { label: "Confirm on House", href: p.href },
        decisionRisk: ["device"],
      });
      return { proposed: true, executed: false, risk: p.risk, confirmAt: p.href, item: brief(item) };
    },
  }),
  ...RUN_TOOLS,
  ...TASK_TOOLS,
  ...TODO_TOOLS,
  ...FEED_TOOLS,
];

export const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));
