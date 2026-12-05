import { requirePage } from "@/server/auth/page";
import { BriefView } from "@/components/brief/BriefView";
import { HomeView } from "./HomeView";

export const metadata = { title: "Home" };

/**
 * Home is the dashboard: the day's brief, what needs you and what is running (owner, 2026-12-04). It shows for
 * everyone with the brief; only its written words wait for the AI brief, and with that off the page is the rules
 * brief, built from Atlas' own data. `?view=list` is the ranked list, and people without the brief get the list.
 */
export default async function HomePage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const user = await requirePage();
  const { view } = await searchParams;
  const brief = view !== "list" && user.capabilities.has("brief.use");
  return brief ? <BriefView home /> : <HomeView />;
}
