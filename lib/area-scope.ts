/**
 * The scope the shell stands in (the phone bar's area switch, the Sessions sheet): an area OR a project, nested as
 * deep as the owner files them. The switch draws the tree; everything scoped counts what sits under the node.
 * Pure and client-safe.
 */
import { subtreeIds } from "@/lib/coordinator/item-card";
import type { Session } from "@/lib/sessions";
import type { WorkItem } from "@/lib/work";

type Node = Pick<WorkItem, "id" | "parentId" | "kind" | "title" | "archived">;

/** Areas and projects: what the switch lists. */
export const isScope = (i: Pick<WorkItem, "kind" | "archived">) => !i.archived && (i.kind === "area" || i.kind === "project");

export type ScopeNode = { id: string; title: string; kind: "area" | "project"; depth: number; children: ScopeNode[] };

/** Every area with the areas and projects inside it, in the order the items come (their sort order). */
export function scopeTree(items: readonly Node[]): ScopeNode[] {
  const scopes = items.filter(isScope);
  const kids = new Map<string | null, Node[]>();
  for (const i of scopes) kids.set(i.parentId, [...(kids.get(i.parentId) ?? []), i]);
  const build = (parent: string | null, depth: number, seen: Set<string>): ScopeNode[] =>
    (kids.get(parent) ?? [])
      .filter((i) => !seen.has(i.id))
      .map((i) => {
        const next = new Set(seen).add(i.id);
        return {
          id: i.id,
          title: i.title,
          kind: i.kind === "area" ? "area" : "project",
          depth,
          children: build(i.id, depth + 1, next),
        };
      });
  // A scope whose parent is not a scope (a project under a task) hangs under nothing: it is left out.
  return build(null, 0, new Set());
}

/** The tree flattened, depth first: rows for the switch. */
export function flattenScopes(nodes: readonly ScopeNode[]): ScopeNode[] {
  return nodes.flatMap((n) => [n, ...flattenScopes(n.children)]);
}

/**
 * The scopes from the top area down to the one the node stands in: a task stands in its project (or its area).
 * Empty when the node is unknown or sits in no area.
 */
export function scopePath(items: readonly Node[], nodeId: string | null): Node[] {
  if (!nodeId) return [];
  const byId = new Map(items.map((i) => [i.id, i]));
  const chain: Node[] = [];
  let cur = byId.get(nodeId) ?? null;
  for (let guard = 0; cur && guard < 50; guard++) {
    chain.unshift(cur);
    cur = cur.parentId ? (byId.get(cur.parentId) ?? null) : null;
  }
  if (!chain.length || chain[0]!.parentId !== null) return [];
  return chain.filter(isScope);
}

/** The sessions working under a scope: on a task inside it, or started on the area itself. */
export function inScope(sessions: readonly Session[], items: readonly Pick<WorkItem, "id" | "parentId">[], scopeId: string | null): Session[] {
  if (!scopeId) return [...sessions];
  const under = subtreeIds(items, scopeId);
  return sessions.filter((s) => (s.task ? under.has(s.task.id) : s.area?.id === scopeId));
}

/** Per scope, how many sessions under it need you (needs input or your turn). */
export function needsByScope(sessions: readonly Session[], items: readonly Pick<WorkItem, "id" | "parentId">[]): Map<string, number> {
  const byId = new Map(items.map((i) => [i.id, i]));
  const out = new Map<string, number>();
  for (const s of sessions) {
    if (s.state !== "needs_input" && s.state !== "your_turn") continue;
    let id: string | null = s.task?.id ?? s.area?.id ?? null;
    for (let guard = 0; id && guard < 50; guard++) {
      out.set(id, (out.get(id) ?? 0) + 1);
      id = byId.get(id)?.parentId ?? null;
    }
  }
  return out;
}

/** The scopes whose title matches, each with its path ("Church › Sound cart"), for the switch's search. */
export function searchScopes(nodes: readonly ScopeNode[], query: string): { node: ScopeNode; path: string }[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const out: { node: ScopeNode; path: string }[] = [];
  const walk = (list: readonly ScopeNode[], above: string[]) => {
    for (const n of list) {
      if (n.title.toLowerCase().includes(q)) out.push({ node: n, path: [...above, n.title].join(" › ") });
      walk(n.children, [...above, n.title]);
    }
  };
  walk(nodes, []);
  return out;
}
