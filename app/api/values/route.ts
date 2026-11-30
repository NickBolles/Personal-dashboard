import { api } from "@/server/http/api";
import { BRIEF_CAP } from "@/server/brief";
import { listValues, putValues } from "@/server/values/store";
import { valuesPutSchema, type ValuesPut } from "@/lib/values";

export const dynamic = "force-dynamic";

/** What you value: each life area, its weight (they add up to 100) and the rules that sort time into it (docs/values.md). */
export const GET = api(({ user }) => ({ values: listValues(user.id) }), { cap: BRIEF_CAP });

/** Replace the list. A Life Progress import sends the same shape with `source: "import"`. */
export const PUT = api<ValuesPut>(({ user, body, correlationId }) => putValues(user, body, correlationId), { body: valuesPutSchema, cap: BRIEF_CAP });
