import "server-only";
import { maskAccountNumbers } from "@/lib/ai-redact";
import { detectSensitivity } from "@/server/ai/rules";
import { z, ZodError } from "zod";
import { audit } from "@/server/audit";
import { HttpError } from "@/server/http/errors";
import { withVia } from "@/server/work/actor";
import { rateLimited, type AgentPrincipal } from "./tokens";
import { TOOLS, TOOL_BY_NAME } from "./tools";
import { activeScheduledRunFor } from "@/server/agents/schedules";
import { digestLine } from "@/lib/agent-feed";
import { followsAnything, unread } from "./feed";
import { FEED_TOOL_NAMES } from "./feed-tools";

/** Tools that write directly (not proposals/decisions/run bookkeeping): off while the profile's scheduled run is active. */
export const SCHEDULED_GUARDED = new Set([
  "jarvis_create_item",
  "jarvis_update_item",
  "jarvis_settle",
  "jarvis_add_note",
  "jarvis_link",
  "jarvis_file_conversation",
  "jarvis_tasks_create",
  "jarvis_tasks_update",
  "jarvis_tasks_complete",
  "jarvis_tasks_undo",
]);

/**
 * Atlas MCP server (streamable HTTP, JSON responses; docs/agent-tools.md). Stateless: every POST
 * carries one JSON-RPC message and the agent token. Supports initialize, ping, tools/list and
 * tools/call; notifications get 202. Batches are refused (MCP 2025-06-18 dropped them).
 */

export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
/** Request body cap for /api/mcp (tool inputs are capped far below this by their schemas). */
export const MCP_MAX_BODY_BYTES = 64 * 1024;

type RpcId = string | number | null;
type RpcResponse = { jsonrpc: "2.0"; id: RpcId; result?: unknown; error?: { code: number; message: string; data?: unknown } };

const rpcSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string().max(200), z.number()]).optional(),
  method: z.string().max(100),
  params: z.record(z.string(), z.unknown()).optional(),
});

const ok = (id: RpcId, result: unknown): RpcResponse => ({ jsonrpc: "2.0", id, result });
const fail = (id: RpcId, code: number, message: string, data?: unknown): RpcResponse => ({
  jsonrpc: "2.0",
  id,
  error: { code, message, ...(data ? { data } : {}) },
});

let cachedList: unknown[] | null = null;
export function toolList() {
  cachedList ??= TOOLS.map((t) => {
    const schema = z.toJSONSchema(t.input, { io: "input" }) as Record<string, unknown>;
    delete schema.$schema;
    return { name: t.name, description: `${t.description} (scope: ${t.scope})`, inputSchema: schema };
  });
  return cachedList;
}

type ToolResult = { content: { type: "text"; text: string }[]; isError?: true; structuredContent?: unknown };
const textResult = (value: unknown, isError = false): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  ...(isError ? { isError: true } : { structuredContent: value }),
});

/**
 * Piggyback (docs/duet.md): no MCP client shows a server push between turns, so the requester learns about its
 * tasks on its next call instead. While updates are unread, every successful result gets one extra text block
 * (and `atlasUpdates` in structuredContent) saying how many and of what kind. Never fails the call.
 */
function withDigest(agent: AgentPrincipal, tool: string, result: ToolResult) {
  if (FEED_TOOL_NAMES.has(tool) || !agent.scopes.includes("work.read")) return result;
  try {
    if (!followsAnything(agent)) return result;
    const { entries } = unread(agent);
    const line = digestLine(entries);
    if (!line) return result;
    result.content.push({ type: "text", text: line });
    if (result.structuredContent && typeof result.structuredContent === "object" && !Array.isArray(result.structuredContent))
      result.structuredContent = { ...(result.structuredContent as Record<string, unknown>), atlasUpdates: { unread: entries.length, note: line } };
  } catch (err) {
    console.error("[jarvis] mcp digest failed", err instanceof Error ? err.message : "error");
  }
  return result;
}

/** Handle one JSON-RPC message. Returns null for notifications (HTTP 202). */
export async function handleMcp(agent: AgentPrincipal, raw: unknown, correlationId: string): Promise<RpcResponse | null> {
  if (Array.isArray(raw)) return fail(null, -32600, "Batches aren't supported");
  const parsed = rpcSchema.safeParse(raw);
  if (!parsed.success) return fail(null, -32600, "Invalid JSON-RPC request");
  const { id, method, params } = parsed.data;
  if (id === undefined) return null; // notification (initialized, cancelled, …)
  switch (method) {
    case "initialize": {
      const asked = typeof params?.protocolVersion === "string" ? params.protocolVersion : "";
      const protocolVersion = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0];
      return ok(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "jarvis", version: "1.0.0" },
        instructions:
          "Atlas work items for the owner. Writes are attributed to you, logged and undoable. When work you did is verifiably complete (PR merged or change live, and you checked it), settle its item yourself with jarvis_settle (or jarvis_run_update state done + settle): a one-line summary plus evidence, only on items your run is on, never with an open decision; the owner can undo it. You can't archive, move, split, merge, delete, abandon or answer decisions — propose those (and any settle you're refused) with jarvis_request_change. AI-excluded subtrees are hidden. Household to-dos and chores (Skylight, Home Assistant to-do lists incl. Google Tasks, Atlas to-dos) are the jarvis_tasks_* tools when the token has todos.read / todos.write: use them instead of calling Skylight or Home Assistant directly. Never include credentials, tokens or full account numbers. " +
          'Tasks you start (jarvis_start_task / jarvis_hand_off) run in their own chat with another agent and report back to you through Atlas: call jarvis_updates at the start of every check-in and whenever a tool result carries an [Atlas] line; use jarvis_wait_for_update while you are actively waiting; answer questions addressed to you (question_for_you) with jarvis_answer_question; for "how is X going" call jarvis_task_status. Decisions (D-n) and approvals are the owner\'s alone: tell the owner, never answer them yourself.',
      });
    }
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, { tools: toolList().filter((t) => agent.scopes.includes(TOOL_BY_NAME.get((t as { name: string }).name)!.scope)) });
    case "tools/call":
      return ok(id, await callTool(agent, params ?? {}, correlationId));
    default:
      return fail(id, -32601, "Method not found");
  }
}

async function callTool(agent: AgentPrincipal, params: Record<string, unknown>, correlationId: string) {
  const name = typeof params.name === "string" ? params.name.slice(0, 100) : "";
  const t = TOOL_BY_NAME.get(name);
  const log = (result: "ok" | "rejected" | "error", code?: string) =>
    audit({
      actor: agent.via,
      action: "agent.mcp",
      source: "agent",
      sourceRecord: name || "?",
      result,
      correlationId,
      detail: { tokenId: agent.tokenId, ...(code ? { code } : {}) },
    });
  if (!t) {
    log("rejected", "unknown_tool");
    return textResult({ error: "unknown_tool", message: `No tool named ${name || "(missing)"}` }, true);
  }
  if (!agent.scopes.includes(t.scope)) {
    log("rejected", "scope");
    return textResult({ error: "forbidden", message: `This token lacks the ${t.scope} scope` }, true);
  }
  if (SCHEDULED_GUARDED.has(t.name) && activeScheduledRunFor(agent.user.id, agent.profile)) {
    // A scheduled run's direct writes would bypass the area's autonomy policy: route them through the
    // run's proposals block, where Atlas applies Propose-only / Act-on-low-risk (#230).
    log("rejected", "scheduled_run");
    return textResult(
      {
        error: "scheduled_run",
        message:
          "A scheduled run for this agent is active, so direct writes are off. List the change in the jarvis-proposals block instead; Atlas applies the area's autonomy policy (decisions in Needs you, low-risk changes only where allowed).",
      },
      true,
    );
  }
  if (rateLimited(agent.tokenId)) {
    log("rejected", "rate_limited");
    return textResult({ error: "rate_limited", message: "Too many calls; slow down and retry in a minute" }, true);
  }
  try {
    const args = t.input.parse(params.arguments ?? {});
    const value = await withVia(agent.via, () => t.run(args, { agent, correlationId }));
    log("ok");
    // Preserve structured data while screening every string, including nested notes and links.
    // Ids, links and SHAs are never masked (they are not account numbers and agents need them verbatim).
    const verbatim = (key: string) => /^(id|url|href|sha)$|(Id|Url|Href|Sha|At)$/.test(key);
    const safe = JSON.parse(
      JSON.stringify(value, (key, v) =>
        typeof v === "string" && !verbatim(key) ? (detectSensitivity(v) === "credentials" ? "[credentials blocked]" : maskAccountNumbers(v)) : v,
      ),
    );
    return withDigest(agent, t.name, textResult(safe));
  } catch (err) {
    if (err instanceof ZodError) {
      log("rejected", "validation");
      return textResult({ error: "validation", issues: err.issues.slice(0, 10).map((i) => ({ path: i.path.join("."), message: i.message })) }, true);
    }
    if (err instanceof HttpError) {
      log(err.status === 403 || err.status === 404 ? "rejected" : "error", err.code);
      return textResult({ error: err.code, message: err.message }, true);
    }
    console.error(`[jarvis] mcp tool ${name} failed ${correlationId}`, err instanceof Error ? err.message : "error");
    log("error", "internal");
    return textResult({ error: "internal", message: "Something went wrong", correlationId }, true);
  }
}
