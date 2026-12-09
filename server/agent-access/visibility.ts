import "server-only";
import { HttpError } from "@/server/http/errors";
import { effectiveAreaPolicy } from "@/server/ai/rules";
import { listItems } from "@/server/work/store";
import type { WorkItem } from "@/lib/work";

/**
 * What agents may see (docs/agent-tools.md): the owner's items minus aiPolicy=excluded subtrees and archived ones.
 * Its own module so tool modules can import it without evaluating the tools.ts registry (import cycles).
 */
export function agentItems(userId: string): { items: WorkItem[]; byId: Map<string, WorkItem> } {
  const all = listItems(userId);
  const byId = new Map(all.map((i) => [i.id, i]));
  const hidden = new Map<string, boolean>();
  const isHidden = (i: WorkItem | undefined, depth = 0): boolean => {
    if (!i) return true;
    const known = hidden.get(i.id);
    if (known !== undefined) return known;
    let h = i.archived;
    if (!h) h = effectiveAreaPolicy({ title: i.title, aiPolicy: i.settings?.aiPolicy ?? null }) === "excluded";
    if (!h && i.parentId !== null) h = depth > 60 ? true : isHidden(byId.get(i.parentId), depth + 1);
    hidden.set(i.id, h);
    return h;
  };
  const items = all.filter((i) => !isHidden(i));
  return { items, byId: new Map(items.map((i) => [i.id, i])) };
}

export function visible(userId: string, itemId: string): WorkItem {
  const v = agentItems(userId).byId.get(itemId);
  if (!v) throw new HttpError(404, "not_found", "No item with that id (or it isn't available to agents)");
  return v;
}
