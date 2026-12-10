/**
 * A same-origin link to an Atlas item (`/areas?item=<id>`, `/work?item=<id>`, optionally with `session=`), read
 * back out of a reply: the coordinator shows it as a task chip that opens the task's chat. Pure and client-safe.
 */
export type TaskLink = { id: string; session: string | null };

const ID = /^[\w-]{1,64}$/;

export function taskLinkOf(href: string): TaskLink | null {
  if (!href.startsWith("/") || href.startsWith("//")) return null;
  let url: URL;
  try {
    url = new URL(href, "https://atlas.invalid");
  } catch {
    return null;
  }
  if (url.pathname !== "/areas" && url.pathname !== "/work") return null;
  const id = url.searchParams.get("item");
  if (!id || !ID.test(id)) return null;
  const session = url.searchParams.get("session");
  return { id, session: session && ID.test(session) ? session : null };
}
