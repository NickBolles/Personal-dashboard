import { api } from "@/server/http/api";
import { HttpError } from "@/server/http/errors";
import { BRIEF_CAP } from "@/server/brief";
import { listInsights } from "@/server/insights/store";

export const dynamic = "force-dynamic";

/**
 * Insights waiting (`?status=open`, the default: open, or put off until a day that has come), or the last
 * 30 days whatever happened to them (`?status=all`). Home's carousel, the Insights stack and the sky's glows
 * all read these (docs/insights.md).
 */
export const GET = api(
  ({ req, user }) => {
    const status = req.nextUrl.searchParams.get("status") ?? "open";
    if (status !== "open" && status !== "all") throw new HttpError(400, "bad_status", "status must be open or all");
    return listInsights(user, { status });
  },
  { cap: BRIEF_CAP },
);
