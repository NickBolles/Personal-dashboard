import type { z } from "zod";
import { api } from "@/server/http/api";
import { reviseArtifact } from "@/server/artifacts/store";
import { reviseArtifactSchema } from "@/lib/artifacts";

/** Register a new version: it replaces this one, which becomes Superseded. */
export const POST = api<z.infer<typeof reviseArtifactSchema>, { id: string }>(
  ({ user, params, body, correlationId }) => ({ artifact: reviseArtifact(user, params.id, body, correlationId) }),
  { cap: "work.use", body: reviseArtifactSchema },
);
