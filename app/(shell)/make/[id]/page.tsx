import { requirePage } from "@/server/auth/page";
import { ArtifactView } from "@/components/make/ArtifactView";

export const metadata = { title: "Made" };

/** One artifact: where it came from, how to open it, its versions and Revise. */
export default async function ArtifactRoute({ params }: { params: Promise<{ id: string }> }) {
  await requirePage("work.use");
  const { id } = await params;
  let decoded = id;
  try {
    decoded = decodeURIComponent(id);
  } catch {
    /* keep it as given */
  }
  return <ArtifactView id={decoded} />;
}
