import { requirePage } from "@/server/auth/page";
import { MakeView } from "@/components/make/MakeView";

export const metadata = { title: "Make" };

/** Make: ask for something new, the routines that run on their own, and the shelf of what agents made. */
export default async function MakePage() {
  await requirePage("work.use");
  return <MakeView />;
}
