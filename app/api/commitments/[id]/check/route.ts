import { api } from "@/server/http/api";
import { BRIEF_CAP } from "@/server/brief";
import { checkCommitment } from "@/server/values/store";
import { commitmentCheckSchema, type CommitmentCheck } from "@/lib/values";

type P = { id: string };

/** Tick (`done: true`) or untick a day of this week for a commitment kept by hand. */
export const POST = api<CommitmentCheck, P>(({ user, body, params }) => checkCommitment(user, params.id, body), {
  body: commitmentCheckSchema,
  cap: BRIEF_CAP,
});
