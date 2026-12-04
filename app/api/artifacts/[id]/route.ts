import type { z } from "zod";
import { api } from "@/server/http/api";
import { getArtifact, updateArtifact } from "@/server/artifacts/store";
import { updateArtifactSchema } from "@/lib/artifacts";

export const GET = api<undefined, { id: string }>(({ user, params }) => getArtifact(user, params.id), { cap: "work.use" });

/** Rename, or move between Draft, Live and Superseded. The answer carries what Undo puts back. */
export const PATCH = api<z.infer<typeof updateArtifactSchema>, { id: string }>(
  ({ user, params, body, correlationId }) => updateArtifact(user, params.id, body, correlationId),
  { cap: "work.use", body: updateArtifactSchema },
);
