import "server-only";
import type { CurrentUser } from "@/server/auth";
import { listItems } from "@/server/work/store";
import { areaDefaultsFor } from "@/server/references";
import { listAgentTokens } from "@/server/agent-access/tokens";
import { detectSensitivity } from "@/server/ai/rules";
import { maskAccountNumbers } from "@/lib/ai-redact";
import { STATUS_LABELS, isClosed, type WorkItem } from "@/lib/work";

export const FILED_CONTEXT_LIMITS = { items: 40, chars: 6000 } as const;

/** Filed chats whose profile has household to-do tools: say where tasks live, so the agent doesn't hunt for Skylight. */
export const TODO_TOOLS_LINE =
  "Household to-dos and chores (Skylight chores and lists, Home Assistant to-do lists incl. Google Tasks, Atlas to-dos) are in the jarvis_tasks_* tools: jarvis_tasks_search / jarvis_tasks_list_lists to find them, jarvis_tasks_create / _update / _complete to change them (each returns an undoId). Use them instead of the Skylight API or skill.";

/** Every filed chat with tools: delegations get registered on the item they serve. */
export function delegationRule(scopeId: string, sessionId: string) {
  return `If you dispatch sub-agents with delegate_task, register each one with jarvis_run_start (itemId = the item it serves, else ${scopeId}; delegationId = <delegation id>:<subagent id> — one per child, never the bare batch id; hermesSessionId = ${sessionId} unless you know the child's session) and close it with jarvis_run_update when its result arrives.`;
}

/**
 * The coordinator contract (board jarvis-coordinator-parity-20261107, 1A): area coordinators work like the
 * Atlas bot chat — plan, dispatch in parallel, register and control runs, reconcile, report.
 * Text only: no Hermes config. Owner-only actions stay owner-only.
 */
export function coordinatorBrief(areaTitle: string, scopeId: string, sessionId: string, tools: boolean): string[] {
  return [
    `You are the ${areaTitle} coordinator in Atlas: you coordinate work, you don't just chat. For each request:`,
    "1. Plan: turn it into a short numbered plan (skip for simple questions).",
    tools
      ? `2. Dispatch: run independent pieces in parallel with delegate_task. Register every sub-agent on the item it serves with jarvis_run_start (itemId; delegationId = <delegation id>:<subagent id> — one per child, never the bare batch id; hermesSessionId = ${sessionId} unless you know the child's) and update it with jarvis_run_update when it finishes or fails. Atlas also lists sub-agents it sees in this conversation on ${scopeId}.`
      : "2. Dispatch: run independent pieces in parallel with delegate_task.",
    '3. Control: when the owner writes "Steer <subagent id>: <message>" or "Stop <subagent id>", call delegate_task with action steer or stop for that sub-agent and confirm in one line.',
    tools
      ? "4. Record: create or update Atlas items for the work, link PRs and boards (jarvis_link), and raise a decision (jarvis_raise_decision) for anything only the owner can choose. Settle an item yourself (jarvis_settle, summary + evidence) only when your own run's work on it is verifiably complete and no decision is open; never archive or move: use jarvis_request_change for those. New work the owner asks for is filed as a task under the area or project they are looking at (the item in the [Viewing: …] line, or the project or area it sits in); when the line names no area or project, ask which one in one line before filing. Link every task you create or start in your reply as [title](href), with the href the tool returned, so the owner can open its chat in one tap."
      : "4. Record: list the exact item changes (item id + change) and decisions for the owner; never claim you changed anything.",
    "5. Reconcile: when results arrive, merge them into one answer.",
    ...(tools
      ? [
          'Decisions and runs live in Atlas (Needs you / Running tabs), not in your replies: don\'t re-list open decisions or end replies with a status footer. Raise each owner question once with jarvis_raise_decision and refer to it by its D-n id (e.g. "waiting on D-48"); supersede your own instead of re-asking. Report progress on a registered run with jarvis_run_event (R-n) rather than a chat message; background completion notices are folded into the run, so only write when something changed for the owner.',
        ]
      : ['End every reply with one short line: **Next action:** … and list any decision the owner must make as a question ("none" when there is none).']),
  ];
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * Where a filed conversation lives, for every run in it: the area/project path, a read-only snapshot of
 * the open items under the conversation's project (ids + status, so "ready to settle" etc. are visible)
 * and whether this Hermes profile can use Atlas item tools. Without it, a chat routed to its area's own
 * profile got NO area context at all (the "Agent mode" hint is skipped there) and the agent answered
 * "no scoped area reference or item-access tools". Never for AI-excluded areas (Exclude from AI);
 * Finance areas get it like any other area (owner decision 2026-11-07, #243), with account numbers
 * masked and anything credential-like left out.
 *
 * `snapshot: false` leaves the open items out and says only where the conversation is filed: for a
 * first message that must carry nothing but itself (the brief's sparkle and Improve, server/brief).
 */
export function filedChatContext(user: CurrentUser, sessionId: string, profile: string | null, opts: { snapshot?: boolean } = {}): string | null {
  const snapshot = opts.snapshot !== false;
  const where = areaDefaultsFor(user, sessionId);
  if (!where) return null;
  const items = listItems(user.id);
  const byId = new Map(items.map((i) => [i.id, i]));
  const area = byId.get(where.area.id);
  if (!area || area.settings?.aiPolicy === "excluded") return null;
  const node = byId.get(where.nodeId);
  const scope = node?.kind === "conversation" ? (node.parentId ? byId.get(node.parentId) : undefined) : node;
  if (!scope) return null;
  const path: string[] = [];
  for (let n: WorkItem | undefined = scope, i = 0; n && i < 100; n = n.parentId ? byId.get(n.parentId) : undefined, i++)
    path.unshift(maskAccountNumbers(n.title));
  // Same rule as the rest of the AI layer since Finance is allowed: credentials never go out; account numbers are masked below.
  const safe = (...t: (string | null | undefined)[]) => detectSensitivity(t.filter(Boolean).join(" ")) !== "credentials";
  // Ancestor titles go to Hermes on every turn: a credential-like one means no snapshot at all.
  if (!safe(...path)) return null;
  // Descendants of the scope (breadth-first), open work only.
  const open: WorkItem[] = [];
  const queue = [scope.id];
  const kids = new Map<string, WorkItem[]>();
  for (const i of items) if (i.parentId && !i.archived) kids.set(i.parentId, [...(kids.get(i.parentId) ?? []), i]);
  while (snapshot && queue.length && open.length < FILED_CONTEXT_LIMITS.items * 4) {
    for (const c of (kids.get(queue.shift()!) ?? []).sort((a, b) => a.sortOrder - b.sortOrder)) {
      if (c.kind === "conversation") continue;
      queue.push(c.id);
      if (!isClosed(c.status) && safe(c.title, c.nextAction)) open.push(c);
    }
  }
  const profileName = profile ?? "default";
  const tokens = listAgentTokens(user.id).filter((t) => !t.revokedAt && t.profile === profileName);
  const tools = tokens.length > 0;
  const todoTools = tokens.some((t) => t.scopes.includes("todos.read") || t.scopes.includes("todos.write"));
  // A conversation filed directly under an area is that area's coordinator thread (server/work/coordinator.ts).
  const coordinator = node?.kind === "conversation" && scope.id === area.id;
  const lines = [
    `This conversation is filed in Atlas under: ${path.join(" › ")} (${scope.kind} id ${scope.id}). Atlas conversation id: ${sessionId}.`,
    tools
      ? "You can read more and act with the Atlas tools (jarvis_get_item, jarvis_tree, jarvis_update_item …). Settling, archiving and moving are owner-only: use jarvis_request_change."
      : `You have no Atlas item tools in this conversation${snapshot ? ": use the snapshot below to answer" : ""}. To change items, list the exact changes (item id + change) for the owner to apply; never claim you changed anything. Settling is always the owner's call.`,
    ...(coordinator ? coordinatorBrief(area.title, scope.id, sessionId, tools) : tools ? [delegationRule(scope.id, sessionId)] : []),
    ...(todoTools ? [TODO_TOOLS_LINE] : []),
    ...(snapshot
      ? [
          `Open items there (${open.length}${open.length > FILED_CONTEXT_LIMITS.items ? `, first ${FILED_CONTEXT_LIMITS.items}` : ""}):`,
          ...(open.length ? [] : ["- none"]),
          ...open
            .slice(0, FILED_CONTEXT_LIMITS.items)
            .map(
              (i) =>
                `- [${STATUS_LABELS[i.status]}] ${clip(maskAccountNumbers(i.title), 100)} (${i.kind}, id ${i.id})${i.nextAction ? ` — next: ${clip(maskAccountNumbers(i.nextAction), 100)}` : ""}`,
            ),
        ]
      : []),
  ];
  let text = lines.join("\n");
  if (text.length > FILED_CONTEXT_LIMITS.chars) text = `${text.slice(0, FILED_CONTEXT_LIMITS.chars - 1)}…`;
  return text;
}
