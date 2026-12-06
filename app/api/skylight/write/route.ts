import { api } from "@/server/http/api";
import { skylightWriteOp, type SkylightWriteResult } from "@/lib/skylight-write";
import { performSkylightWrite } from "@/server/skylight-writes";

export const POST = api(async ({ body, user, correlationId }): Promise<SkylightWriteResult> => performSkylightWrite(body, user, correlationId), {
  cap: "skylight.write",
  body: skylightWriteOp,
});
