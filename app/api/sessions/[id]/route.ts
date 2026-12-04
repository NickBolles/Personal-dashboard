import { api } from "@/server/http/api";
import { getSession } from "@/server/sessions/read";

export const GET = api<undefined, { id: string }>(
  ({ user, params }) => {
    let id = params.id;
    try {
      id = decodeURIComponent(id);
    } catch {
      /* keep the raw value: it will not match */
    }
    return { session: getSession(user, id) };
  },
  { cap: "work.use" },
);
