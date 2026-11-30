import { api } from "@/server/http/api";
import { BRIEF_CAP } from "@/server/brief";
import { insightWeek } from "@/server/insights/store";

export const dynamic = "force-dynamic";

/** The Insights page's week: the four numbers, finished by day, done against added, open by area, workouts and check-ins. */
export const GET = api(({ user }) => insightWeek(user), { cap: BRIEF_CAP });
