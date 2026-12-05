import type { z } from "zod";
import { api } from "@/server/http/api";
import { createArtifact, listArtifacts } from "@/server/artifacts/store";
import { createArtifactSchema, listArtifactsSchema } from "@/lib/artifacts";

/** The artifact registry (lib/artifacts.ts): every doc, page, dashboard, PR and file, with where it came from. */
export const GET = api(
  ({ user, req }) => {
    const p = req.nextUrl.searchParams;
    const filter = listArtifactsSchema.parse(Object.fromEntries(["area", "task", "kind", "state"].flatMap((k) => (p.get(k) ? [[k, p.get(k)]] : []))));
    return { artifacts: listArtifacts(user, filter) };
  },
  { cap: "work.use" },
);

export const POST = api<z.infer<typeof createArtifactSchema>>(({ user, body, correlationId }) => ({ artifact: createArtifact(user, body, correlationId) }), {
  cap: "work.use",
  body: createArtifactSchema,
});
