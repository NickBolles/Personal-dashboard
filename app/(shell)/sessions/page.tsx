import { requirePage } from "@/server/auth/page";
import { SessionsPage } from "@/components/sessions/SessionsPage";

export const metadata = { title: "Sessions" };

/** Every session on every runtime, as a page (the Sessions sheet opens from the bar; this is its full-size form). */
export default async function SessionsRoute() {
  await requirePage("work.use");
  return <SessionsPage />;
}
