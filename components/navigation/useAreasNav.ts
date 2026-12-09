"use client";

import { usePathname, useRouter } from "next/navigation";

/**
 * Opens an /areas address. On /areas itself the page follows the address only on Back and Forward (popstate), so
 * the address is pushed and a popstate sent: the task opens in place with no reload. Elsewhere, a link's own click
 * navigates (pass its event); a call without one pushes the route.
 */
export function useAreasNav() {
  const router = useRouter();
  const pathname = usePathname();
  return (href: string, event?: { preventDefault: () => void }) => {
    if (pathname === "/areas" && href.startsWith("/areas")) {
      event?.preventDefault();
      window.history.pushState({ jarvisAreas: true }, "", href);
      window.dispatchEvent(new PopStateEvent("popstate"));
    } else if (!event) router.push(href);
  };
}
