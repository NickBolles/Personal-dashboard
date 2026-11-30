import { requirePage } from "@/server/auth/page";
import { InsightsView } from "@/components/insights/InsightsView";

export const metadata = { title: "Insights" };

export default async function InsightsPage() {
  await requirePage("brief.use");
  return <InsightsView />;
}
