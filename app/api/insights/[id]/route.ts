import { api } from "@/server/http/api";
import { insightActionSchema, type InsightActionInput } from "@/lib/insights";
import { BRIEF_CAP } from "@/server/brief";
import { decideInsight } from "@/server/insights/store";

type P = { id: string };

/**
 * Archive an insight (never raised again), put it off until tomorrow (Later), turn picked steps into tasks
 * in Ready (Act), or Reopen it (the Undo of any of those; tasks Act made go back while untouched).
 */
export const POST = api<InsightActionInput, P>(({ user, body, params, correlationId }) => decideInsight(user, params.id, body, correlationId), {
  body: insightActionSchema,
  cap: BRIEF_CAP,
});
