import { requirePage } from "@/server/auth/page";
import { ValuesSettingsView } from "./ValuesSettingsView";

export const metadata = { title: "Values" };

export default async function ValuesSettingsPage() {
  await requirePage("brief.use");
  return <ValuesSettingsView />;
}
