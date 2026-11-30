import { api } from "@/server/http/api";
import { HttpError } from "@/server/http/errors";
import { BRIEF_CAP } from "@/server/brief";
import { skyFor } from "@/server/brief/sky";

export const dynamic = "force-dynamic";

/**
 * Home's sky: today's marks (tasks finished, questions answered, insights
 * waiting), each with what it is, when, its area and a link. `?date=` reads
 * another local day. Read-only, local data only (docs/brief.md#the-sky).
 */
export const GET = api(
  ({ req, user }) => {
    const date = req.nextUrl.searchParams.get("date");
    if (date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, "bad_date", "date must be YYYY-MM-DD");
    return skyFor(user, date ? { date } : {});
  },
  { cap: BRIEF_CAP },
);
