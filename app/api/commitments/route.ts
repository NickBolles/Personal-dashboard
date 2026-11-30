import { api } from "@/server/http/api";
import { BRIEF_CAP } from "@/server/brief";
import { createCommitment, listCommitments } from "@/server/values/store";
import { commitmentCreateSchema, type CommitmentCreate } from "@/lib/values";

export const dynamic = "force-dynamic";

/** Your weekly commitments with this week's count (docs/values.md). */
export const GET = api(({ user }) => listCommitments(user), { cap: BRIEF_CAP });

export const POST = api<CommitmentCreate>(({ user, body, correlationId }) => createCommitment(user, body, correlationId), {
  body: commitmentCreateSchema,
  cap: BRIEF_CAP,
});
