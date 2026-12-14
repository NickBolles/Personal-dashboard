/**
 * Agent self-settle (owner decision D-66, docs/agent-tools.md "Settling your own work"). Pure rules; the
 * store (server/work/agent-settle.ts) loads the facts and these decide. An agent may settle an item only
 * when every check here passes; otherwise it proposes the settle with jarvis_request_change.
 */
import { isFinanceAreaLike } from "./finance-area";
import { isClosed, type AgentSettleMode, type WorkStatus } from "./work";

/** What an area allows: its own setting, else by rule (Finance-like and triage-only areas stay with the owner). */
export function effectiveAgentSettle(area: {
  title: string;
  systemKey?: string | null;
  settings?: { agentSettle?: AgentSettleMode | null; aiPolicy?: string | null } | null;
}): AgentSettleMode {
  const s = area.settings;
  // Exclude from AI hides the area from agents entirely; triage-only can only ever propose.
  if (s?.aiPolicy === "excluded" || s?.aiPolicy === "triage_only") return "owner_only";
  if (s?.agentSettle) return s.agentSettle;
  return isFinanceAreaLike(area) ? "owner_only" : "allowed";
}

export const SETTLE_SUMMARY_MIN = 10;

export type AgentSettleFacts = {
  /** Settings → Agents "Agents may settle their own finished work" (default on) */
  policyOn: boolean;
  areaMode: AgentSettleMode;
  kind: string;
  /** areas (top level) are never settled by agents */
  isTopLevel: boolean;
  status: WorkStatus;
  /** open or deferred D-n decisions on the item (the legacy decision field counts too) */
  openDecisions: number;
  /** a run of this agent's profile, or one this token started (requester), is on the item */
  ownRun: boolean;
  /** the item is assigned to a different agent profile */
  assignedToOtherAgent: boolean;
  /** another profile has an unfinished run on the item */
  otherActiveRun: boolean;
  /** settleGate(...).allowed: every validation passes or is waived */
  gateAllowed: boolean;
  gateReason?: string | null;
  /** open (not closed) child work items, notes and conversations excluded */
  openChildren: number;
  summary: string;
  /** at least one of: a GitHub PR URL, a verification result, an evidence note */
  hasEvidence: boolean;
};

export type AgentSettleRefusal = { ok: false; status: 400 | 403 | 409; code: string; message: string };
export type AgentSettleCheck = { ok: true } | AgentSettleRefusal;

const no = (status: AgentSettleRefusal["status"], code: string, message: string): AgentSettleRefusal => ({ ok: false, status, code, message });
const PROPOSE = "Propose it with jarvis_request_change (op settle) instead.";

/** Every hard limit, in the order an agent can act on (policy, scope, then the item's own state). */
export function agentSettleCheck(f: AgentSettleFacts): AgentSettleCheck {
  if (!f.policyOn) return no(403, "self_settle_off", `The owner has turned agent settling off. ${PROPOSE}`);
  if (f.isTopLevel || f.kind === "area" || f.kind === "conversation" || f.kind === "note")
    return no(400, "bad_item", "Only projects and work items can be settled, not areas, notes or conversations");
  if (f.areaMode === "owner_only") return no(403, "area_owner_only", `Only the owner settles work in this area. ${PROPOSE}`);
  if (f.assignedToOtherAgent) return no(403, "other_profile", `This item belongs to another agent. ${PROPOSE}`);
  if (!f.ownRun) return no(403, "not_your_run", "You can only settle an item your own run is on (jarvis_run_start or a task you started)");
  if (f.otherActiveRun) return no(409, "other_run_active", "Another agent is still working on this item; let it finish first");
  if (f.status === "settled") return no(409, "already_settled", "Already settled");
  if (isClosed(f.status)) return no(409, "closed", "This item is already closed");
  if (f.openDecisions > 0) return no(409, "decision_open", "This item has an open decision: the owner answers it before the item can be settled");
  if (f.openChildren > 0)
    return no(409, "open_children", `${f.openChildren} child item${f.openChildren === 1 ? " is" : "s are"} still open; settle or close them first`);
  if (!f.gateAllowed) return no(409, "settle_blocked", f.gateReason || "Validations don't all pass yet");
  if (f.summary.trim().length < SETTLE_SUMMARY_MIN) return no(400, "summary", "Say what was done in a completion summary (at least 10 characters)");
  if (!f.hasEvidence) return no(400, "evidence", "Give evidence: a PR URL, a verification result or a note on how you checked it");
  return { ok: true };
}

/** The settled reason shown on the item and in Activity. */
export function agentSettleReason(profile: string, summary: string) {
  return `Settled by @${profile}: ${summary.replace(/\s+/g, " ").trim()}`.slice(0, 500);
}
