"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { AnchoredMenu, Button, useAnchoredMenu, type KMenuItem } from "@/components/ui";
import { ChevronIcon, SessionsIcon } from "@/components/icons";
import { openSessions } from "@/components/sessions/events";
import { useSessions } from "@/components/sessions/useSessions";
import { inArea, needsYou } from "@/lib/sessions";
import { useRouteNodeId } from "@/components/agents/useComposerTarget";
import { api } from "@/lib/client/api";
import { areaColor } from "@/lib/area-color";
import type { ItemsResponse, WorkItem } from "@/lib/work";

/**
 * The phone bar (objects plan, "Sessions in the shell"): the orb, the Atlas pill, the area switch and Sessions.
 * The pill itself is the coordinator's tray (GlobalCoordinator), which phone CSS seats in the bar's middle slot;
 * the slot's own link only shows where the tray does not (chat pages, people without Areas).
 */

function useAreas(enabled: boolean) {
  const q = useQuery({
    queryKey: ["work", "items", false],
    queryFn: () => api.get<ItemsResponse>("/api/work/items"),
    enabled,
    staleTime: 30_000,
  });
  const items = q.data?.items ?? [];
  const areas = items.filter((i) => i.parentId === null && i.kind === "area" && !i.archived);
  return { items, areas };
}

/** The area the page stands in: the node in the URL, walked up to its top. */
export function areaOf(items: readonly WorkItem[], nodeId: string | null): WorkItem | null {
  if (!nodeId) return null;
  const byId = new Map(items.map((i) => [i.id, i]));
  let cur = byId.get(nodeId) ?? null;
  for (let guard = 0; cur?.parentId && guard < 50; guard++) cur = byId.get(cur.parentId) ?? cur;
  return cur && cur.parentId === null ? cur : null;
}

/** `listAll`: also load the area list on pages that stand in no area (the switch menu needs it; the pill does not). */
export function useCurrentArea(enabled: boolean, listAll = false) {
  const nodeId = useRouteNodeId();
  const { items, areas } = useAreas(enabled && (listAll || Boolean(nodeId)));
  return { area: areaOf(items, nodeId), areas };
}

/** The pill's middle slot when there is no tray: a plain way into the Atlas chat. */
export function PillFallback({ href }: { href: string }) {
  return (
    <Link href={href} className="atlas-pill-fallback" aria-label="Open Atlas chat">
      <span className="atlas-pill-dot" aria-hidden="true" />
      <span className="atlas-pill-copy">
        <strong>Atlas</strong>
        <span>Ask anything</span>
      </span>
    </Link>
  );
}

/** The chevron beside the pill: pick the area Atlas and the pages stand in. */
export function AreaSwitch() {
  const router = useRouter();
  const menu = useAnchoredMenu();
  const { area, areas } = useCurrentArea(true, true);
  const items: KMenuItem[] = [
    { label: "Switch area", heading: true },
    { label: area ? "Every area" : "Every area (now)", onSelect: () => router.push("/areas") },
    ...areas.map((a) => ({
      label: a.id === area?.id ? `${a.title} (now)` : a.title,
      icon: <span className="atlas-area-dot" style={{ background: areaColor(a.id) }} aria-hidden="true" />,
      onSelect: () => router.push(`/areas?item=${encodeURIComponent(a.id)}`),
    })),
  ];
  const { open, close, openFromTrigger, setTrigger } = menu;
  return (
    <>
      <Button
        ref={setTrigger}
        variant="ghost"
        iconOnly
        className="atlas-bar-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="area-switch"
        icon={<ChevronIcon className="h-5 w-5 rotate-90" />}
        onClick={() => (open ? close() : openFromTrigger())}
      >
        {area ? `Switch area, now ${area.title}` : "Switch area"}
      </Button>
      <AnchoredMenu menu={menu} label="Switch area" items={items} />
    </>
  );
}

/** Sessions: the work running for you, with a badge for the ones waiting on you. */
export function SessionsButton({ enabled }: { enabled: boolean }) {
  const { area } = useCurrentArea(enabled);
  const sessions = useSessions(false, enabled);
  const needs = inArea(sessions.data?.sessions ?? [], area?.id ?? null).filter(needsYou).length;
  return (
    <Link
      href="/sessions"
      className="atlas-bar-btn"
      aria-label={needs ? `Sessions, ${needs} need you` : "Sessions"}
      aria-haspopup="dialog"
      data-testid="sessions-button"
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        openSessions();
      }}
    >
      <span className="relative">
        <SessionsIcon className="h-6 w-6" />
        {needs ? (
          <span aria-hidden="true" data-dynamic className="atlas-bar-badge">
            {needs > 9 ? "9+" : needs}
          </span>
        ) : null}
      </span>
    </Link>
  );
}
