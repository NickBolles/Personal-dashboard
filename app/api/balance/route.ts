import { api } from "@/server/http/api";
import { HttpError } from "@/server/http/errors";
import { BRIEF_CAP } from "@/server/brief";
import { balance } from "@/server/values/store";
import { BALANCE_PERIODS, type BalancePeriod } from "@/lib/values";

export const dynamic = "force-dynamic";

/** Each life area's share of your time this week (`?period=week`) or the last four weeks (`4w`) against its weight. */
export const GET = api(
  ({ req, user }) => {
    const period = req.nextUrl.searchParams.get("period") ?? "week";
    if (!(BALANCE_PERIODS as readonly string[]).includes(period)) throw new HttpError(400, "bad_period", "period must be week or 4w");
    return balance(user, period as BalancePeriod);
  },
  { cap: BRIEF_CAP },
);
