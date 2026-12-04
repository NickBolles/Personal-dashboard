import { api } from "@/server/http/api";
import { BRIEF_CAP } from "@/server/brief";
import { insightAhead } from "@/server/insights/ahead";

export const dynamic = "force-dynamic";

/** The Insights page's Focus (unbroken time on the calendar this week) and Up next (Ready tasks, what is coming). */
export const GET = api(({ user }) => insightAhead(user), { cap: BRIEF_CAP });
