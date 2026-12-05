import { requirePage } from "@/server/auth/page";
import { SessionView } from "@/components/sessions/SessionView";

export const metadata = { title: "Session" };

/** One session: where it runs, its state, its steps and events, and what it made. */
export default async function SessionRoute({ params }: { params: Promise<{ id: string }> }) {
  await requirePage("work.use");
  const { id } = await params;
  let decoded = id;
  try {
    decoded = decodeURIComponent(id);
  } catch {
    /* keep it as given */
  }
  return <SessionView id={decoded} />;
}
