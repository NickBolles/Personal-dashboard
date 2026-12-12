import { z } from "zod";
import { api } from "@/server/http/api";
import { audit } from "@/server/audit";
import { LIVE_PROGRESS_MODES, liveProgressSettings, setLiveProgress } from "@/server/notifications/live-progress";

/** Settings → Phones → Live task progress: which agent runs get an ongoing card on the phone. */
export const GET = api(({ user }) => liveProgressSettings(user.id));

const schema = z.object({ mode: z.enum(LIVE_PROGRESS_MODES) }).strict();

export const PUT = api<z.infer<typeof schema>>(
  ({ body, user, correlationId }) => {
    const next = setLiveProgress(user.id, body.mode);
    audit({ actor: user.id, action: "settings.live_progress", result: "ok", correlationId, detail: { mode: body.mode } });
    return next;
  },
  { body: schema },
);
