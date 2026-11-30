import { api } from "@/server/http/api";
import { BRIEF_CAP } from "@/server/brief";
import { updateCommitment } from "@/server/values/store";
import { commitmentPatchSchema, type CommitmentPatch } from "@/lib/values";

type P = { id: string };

/** Change a commitment, or archive it (`archived: true`). */
export const PATCH = api<CommitmentPatch, P>(({ user, body, params, correlationId }) => updateCommitment(user, params.id, body, correlationId), {
  body: commitmentPatchSchema,
  cap: BRIEF_CAP,
});
