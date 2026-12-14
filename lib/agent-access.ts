/**
 * Scoped agent tokens (docs/agent-tools.md): client-safe scope list, labels and the mint schema.
 * A token lets one Hermes profile act for the owner through Atlas MCP (/api/mcp) only.
 * AI-excluded subtrees are invisible. No scope maps to finance.* module capabilities.
 */
import { z } from "zod";

export const AGENT_SCOPES = [
  "work.read",
  "work.write",
  "decisions.write",
  "runs.write",
  "conversations.file",
  "tasks.run",
  "todos.read",
  "todos.write",
  "approvals.read",
  "approvals.respond",
] as const;
export type AgentScope = (typeof AGENT_SCOPES)[number];

export const AGENT_SCOPE_LABELS: Record<AgentScope, { label: string; hint: string }> = {
  "approvals.respond": {
    label: "Delegate command approval authority (high risk)",
    hint: "Allows approve-once or deny for reviewed requests. The token delegates authority; it is not proof of a human click. No session or always grants.",
  },
  "approvals.read": {
    label: "Read pending approvals",
    hint: "Inspect cached metadata and live bounded approval details; no approval or execution authority",
  },
  "work.read": { label: "Read work", hint: "Areas, projects and items (never AI-excluded areas or credentials)" },
  "work.write": {
    label: "Write work",
    hint: "Create items, update status / next action / fields, add notes and links, settle their own finished work (undoable)",
  },
  "decisions.write": { label: "Ask you", hint: "Raise a Needs-you decision; destructive changes become a proposal for you" },
  "runs.write": { label: "Record runs", hint: "Register agent runs and their progress on items" },
  "conversations.file": { label: "File conversations", hint: "File the agent's own conversations into an area or item" },
  "tasks.run": {
    label: "Start and steer tasks",
    hint: "Open a task's chat with a brief, steer it when you asked for that, hand it to another agent (undoable, daily cap)",
  },
  "todos.read": {
    label: "Read household to-dos",
    hint: "Search Skylight chores and lists, Home Assistant to-do lists (incl. Google Tasks via Home Assistant) and Atlas to-dos",
  },
  "todos.write": {
    label: "Change household to-dos",
    hint: "Add, edit, check off and reopen those to-dos (each change audited and undoable; nothing is deleted)",
  },
};

/**
 * Scopes that deserve a second look before granting: starting and steering tasks runs Hermes models (spends budget)
 * and writes into chats. No scope maps to finance.* or admin, so there is no money scope to flag.
 */
export const RISKY_AGENT_SCOPES: Partial<Record<AgentScope, string>> = {
  "tasks.run": "Starts and steers Hermes runs, which spend model budget",
  "approvals.respond": "Delegates command approval authority, not cryptographic proof of a human click",
};

/** Short pill shown beside each risky scope in the scope pickers; one per RISKY_AGENT_SCOPES key. */
export const RISKY_AGENT_SCOPE_PILLS: Partial<Record<AgentScope, string>> = {
  "tasks.run": "Spends budget",
  "approvals.respond": "Approves commands",
};

/** Normalise a scope list: known scopes only, no repeats, in AGENT_SCOPES order. */
export function normaliseScopes(scopes: readonly string[]): AgentScope[] {
  const set = new Set(scopes);
  return AGENT_SCOPES.filter((s) => set.has(s));
}

/** What changes between two scope lists (both normalised). */
export function scopeDiff(before: readonly string[], after: readonly string[]): { added: AgentScope[]; removed: AgentScope[] } {
  const b = new Set(normaliseScopes(before));
  const a = new Set(normaliseScopes(after));
  return { added: AGENT_SCOPES.filter((s) => a.has(s) && !b.has(s)), removed: AGENT_SCOPES.filter((s) => b.has(s) && !a.has(s)) };
}

/**
 * Defaults offered when minting (work only). Filing conversations, starting tasks and household to-dos are opted
 * into per token (Edit scopes…). Existing tokens keep exactly the scopes they were minted with.
 */
export const DEFAULT_AGENT_SCOPES: AgentScope[] = ["work.read", "work.write", "decisions.write", "runs.write"];

export const AGENT_TOKEN_PREFIX = "jva_";

/** Hermes profile names: lowercase letters, digits, - and _ (same as Settings → Agents routes). */
export const agentProfileSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9_-]{0,31}$/, "Use the Hermes profile name (letters, digits, - or _)");

export const mintAgentTokenSchema = z
  .object({
    name: z.string().trim().min(1, "Name it").max(60),
    profile: agentProfileSchema,
    scopes: z.array(z.enum(AGENT_SCOPES)).min(1, "Pick at least one scope").max(AGENT_SCOPES.length),
  })
  .strict();

/** Edit the scopes of an existing token (same secret; no rotation). */
export const updateAgentScopesSchema = z
  .object({
    scopes: z.array(z.enum(AGENT_SCOPES)).min(1, "Pick at least one scope").max(AGENT_SCOPES.length),
  })
  .strict();

export type AgentTokenView = {
  id: string;
  name: string;
  profile: string;
  scopes: AgentScope[];
  /** last 4 characters of the token */
  hint: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

/** Tokens grouped by Hermes profile (profiles A–Z); inside a group active first, newest first. */
export function groupByProfile(tokens: AgentTokenView[]): [string, AgentTokenView[]][] {
  const groups = new Map<string, AgentTokenView[]>();
  for (const t of tokens) groups.set(t.profile, [...(groups.get(t.profile) ?? []), t]);
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([p, rows]) => [p, [...rows].sort((x, y) => Number(!!x.revokedAt) - Number(!!y.revokedAt) || y.createdAt.localeCompare(x.createdAt))]);
}

export type MintedAgentToken = { token: string; view: AgentTokenView };

export function parseScopes(raw: string | null | undefined): AgentScope[] {
  try {
    const v = JSON.parse(raw ?? "[]") as unknown;
    return Array.isArray(v) ? (v.filter((s) => (AGENT_SCOPES as readonly string[]).includes(s as string)) as AgentScope[]) : [];
  } catch {
    return [];
  }
}
