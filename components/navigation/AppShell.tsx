"use client";

import Link from "next/link";
import { AtlasMark } from "@/components/brand/AtlasMark";
import { usePathname } from "next/navigation";
import { Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/client/api";
import { cx, useOnline } from "@/components/ui";
import {
  BellIcon,
  ChatIcon,
  ChevronIcon,
  GearIcon,
  HomeIcon,
  MenuIcon,
  MoreIcon,
  PlusIcon,
  SearchIcon,
  SessionsIcon,
  TodoIcon,
  ToolIcon,
} from "@/components/icons";
import { useAccess } from "@/components/access";
import { OPEN_SEARCH_EVENT, SearchDialog } from "@/components/search/SearchDialog";
import { WorkflowStartHost } from "@/components/workflows/WorkflowStartHost";
import { QuickActionsHost } from "@/components/quick-actions/ManageQuickActions";
import { allowed, DESTINATIONS, PRIMARY, type Dest } from "./destinations";
import { CommandDock } from "./CommandDock";
import { AreaSwitch, PillFallback, SessionsButton } from "./AtlasBar";
import { HeaderCrumbs, Sidebar, useSidebarCollapsed } from "./Sidebar";
import { NEW_CHAT_EVENT, NEW_WORK_EVENT, OPEN_CAPTURE_EVENT, OVERLAY_CLOSED_EVENT } from "./commands";
import { useAskHermes } from "@/components/chat/useAskHermes";
import { CaptureDialog } from "@/components/work/inbox";
import { ComposerRouteWatcher, useComposerTarget } from "@/components/agents/useComposerTarget";
import { shortcutLabel, useModKey } from "@/lib/client/platform";
import { GlobalCoordinator } from "@/components/coordinator/GlobalCoordinator";
import { openSessions } from "@/components/sessions/events";
import { SessionsSheetHost } from "@/components/sessions/SessionsSheet";
import { useSessions } from "@/components/sessions/useSessions";
import { needsYou } from "@/lib/sessions";

const MORE: Dest = {
  key: "more",
  href: "/more",
  label: "More",
  icon: MoreIcon,
  match: (p) => p === "/more" || DESTINATIONS.some((d) => d.match(p)) || p.startsWith("/settings"),
};

const INBOX: Dest = { key: "inbox", href: "/inbox", label: "Inbox", icon: TodoIcon, match: (p) => p === "/inbox" || p.startsWith("/inbox/") };
const CHAT: Dest = { key: "chat", href: "/chat", label: "Chat", icon: ChatIcon, match: (p) => p.startsWith("/chat") };
const SESSIONS: Dest = { key: "sessions", href: "/sessions", label: "Sessions", icon: SessionsIcon, match: (p) => p.startsWith("/sessions") };
const isAreasPath = (p: string) => p === "/areas" || p.startsWith("/areas/") || p === "/work" || p.startsWith("/work/");

const SETTINGS: Dest = { key: "settings", href: "/settings", label: "Settings", icon: GearIcon, match: (p) => p.startsWith("/settings") };

function destFor(path: string) {
  // Chat has its own memory slot: the top row's Areas link must not return to a chat route.
  if (CHAT.match(path)) return CHAT;
  return [...PRIMARY, SETTINGS, ...DESTINATIONS].find((d) => d.match(path));
}

/** Remember the last sub-view per destination and scroll position per path. */
function useNavMemory(pathname: string) {
  const [memory, setMemory] = useState<Record<string, string>>({});
  useEffect(() => {
    try {
      setMemory(JSON.parse(sessionStorage.getItem("jarvis:navmem") ?? "{}"));
    } catch {
      /* ignore */
    }
  }, []);
  useEffect(() => {
    const d = destFor(pathname);
    if (!d) return;
    const full = pathname + window.location.search;
    setMemory((m) => {
      const next = { ...m, [d.key]: full };
      try {
        sessionStorage.setItem("jarvis:navmem", JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
    const saved = Number(sessionStorage.getItem(`jarvis:scroll:${pathname}`) ?? 0);
    if (saved && !pathname.startsWith("/chat/")) requestAnimationFrame(() => window.scrollTo(0, saved));
    const onScroll = () => sessionStorage.setItem(`jarvis:scroll:${pathname}`, String(window.scrollY));
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [pathname]);
  return (d: Dest) => {
    const m = memory[d.key];
    // Tapping the active destination returns to its root.
    return m && !d.match(pathname) ? m : d.href;
  };
}

const SEGMENT_LABELS: Record<string, string> = { "home-control": "House", "daily-compass": "Daily Compass", home: "Today", chat: "Chat" };
const titleize = (s: string) =>
  SEGMENT_LABELS[s] ??
  decodeURIComponent(s)
    .replace(/[-_]+/g, " ")
    .replace(/^./, (c) => c.toUpperCase());

/** Path crumbs for the desktop header bar: destination, then the sub-path (chat ids collapse to "Conversation"). */
export function breadcrumbFor(pathname: string): { href: string; label: string }[] {
  const parts = pathname.split("/").filter(Boolean);
  if (!parts.length) return [{ href: "/home", label: "Today" }];
  const out: { href: string; label: string }[] = [];
  parts.forEach((seg, i) => {
    const href = "/" + parts.slice(0, i + 1).join("/");
    // /decisions has its own title (the sidebar's "Needs you").
    const top = href === "/decisions" ? "Needs you" : (destFor(href)?.label ?? titleize(seg));
    const label = i === 0 ? top : parts[0] === "chat" ? "Conversation" : titleize(seg);
    out.push({ href, label: i === 0 && parts[0] === "chat" ? "Chat" : label });
  });
  return out.slice(0, 4);
}

export function useUnreadCount() {
  return useQuery({
    queryKey: ["notifications", "count"],
    queryFn: () => api.get<{ unread: number }>("/api/notifications/count"),
    refetchInterval: 30_000,
    staleTime: 10_000,
  });
}

export function AppShell({ children, userName }: { children: ReactNode; userName: string }) {
  const pathname = usePathname();
  const hrefFor = useNavMemory(pathname);
  const online = useOnline();
  const unread = useUnreadCount().data?.unread ?? 0;
  const mainRef = useRef<HTMLElement>(null);
  const { capabilities } = useAccess();
  const primary = PRIMARY.filter((d) => allowed(d, capabilities));
  const hasAreas = primary.some((p) => p.key === "areas");
  const canChat = capabilities.includes("hermes.chat");
  // Desktop/tablet top row (§5): Today · Inbox · Areas · Chat · Alerts · More.
  const topItems: Dest[] = [
    ...primary.filter((d) => d.key === "home"),
    ...(hasAreas ? [INBOX, { ...primary.find((d) => d.key === "areas")!, match: isAreasPath }] : []),
    ...(canChat ? [CHAT] : []),
    ...(capabilities.includes("work.use") ? [SESSIONS] : []),
    ...primary.filter((d) => d.key === "alerts"),
    MORE,
  ];
  // Phone segment (objects plan): Home · Tasks · Make for people who organize work; plain Home · Hermes otherwise.
  const segItems: Dest[] = [
    { key: "home", href: "/home", label: "Home", icon: HomeIcon, match: (p) => p === "/home" || p === "/" || p === "/brief" || p === "/insights" },
    ...(capabilities.includes("work.use")
      ? [
          { key: "tasks", href: "/resume", label: "Tasks", icon: TodoIcon, match: (p: string) => p.startsWith("/resume") || p === "/inbox" || isAreasPath(p) },
          { key: "make", href: "/make", label: "Make", icon: ToolIcon, match: (p: string) => p.startsWith("/make") || p.startsWith("/workflows") },
        ]
      : canChat
        ? [{ key: "chat", href: "/chat", label: "Hermes", icon: ChatIcon, match: (p: string) => p.startsWith("/chat") }]
        : []),
  ];
  const [searchOpen, setSearchOpen] = useState(false);
  const [paletteMode, setPaletteMode] = useState<"search" | "commands">("search");
  const [capturing, setCapturing] = useState(false);
  const [newMenu, setNewMenu] = useState(false);
  const canWork = capabilities.includes("work.use");
  const newChat = useAskHermes();
  // New → Chat follows the area-contextual composer target (lib/composer-target.ts): inside an area,
  // project or item it files the chat there; elsewhere it is plain Atlas (Miscellaneous).
  const composer = useComposerTarget();
  const startChat = useRef(newChat.start);
  useEffect(() => {
    startChat.current = newChat.start;
  });
  useEffect(() => {
    const onCapture = () => setCapturing(true);
    const onNewChat = (e: Event) => void startChat.current({ areaId: (e as CustomEvent<{ areaId?: string | null }>).detail?.areaId ?? null });
    window.addEventListener(OPEN_CAPTURE_EVENT, onCapture);
    window.addEventListener(NEW_CHAT_EVENT, onNewChat);
    return () => {
      window.removeEventListener(OPEN_CAPTURE_EVENT, onCapture);
      window.removeEventListener(NEW_CHAT_EVENT, onNewChat);
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent(OPEN_SEARCH_EVENT, { detail: { mode: "commands" } }));
      } else if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        window.dispatchEvent(new Event(OPEN_SEARCH_EVENT));
      } else if (e.key === "/" && !(e.target as HTMLElement | null)?.closest("input, textarea, select, [contenteditable=true]")) {
        e.preventDefault();
        window.dispatchEvent(new Event(OPEN_SEARCH_EVENT));
      }
    };
    const onOpen = (e: Event) => {
      setPaletteMode((e as CustomEvent<{ mode?: string }>).detail?.mode === "commands" ? "commands" : "search");
      setSearchOpen(true);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_SEARCH_EVENT, onOpen);
    // ?search=1 opens search (the Android app's search shortcut; there's no /search page).
    const url = new URL(window.location.href);
    if (url.searchParams.get("search") === "1") {
      url.searchParams.delete("search");
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
      window.dispatchEvent(new Event(OPEN_SEARCH_EVENT));
    }
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_SEARCH_EVENT, onOpen);
    };
  }, []);

  const badge =
    unread > 0 ? (
      <span
        aria-hidden="true"
        data-dynamic
        className="absolute -right-1.5 -top-1.5 min-w-[18px] rounded-full bg-danger px-1 text-center text-[10px] leading-[18px] font-semibold text-white dark:text-black"
      >
        {unread > 99 ? "99+" : unread}
      </span>
    ) : null;
  const badgeLabel = unread > 0 ? `, ${unread} unread` : "";
  // Sessions (tablet top row): what needs you across every session, the same count the phone bar shows unscoped.
  const sessionsNeed = (useSessions(false, capabilities.includes("work.use")).data?.sessions ?? []).filter(needsYou).length;

  const initials =
    userName
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join("") || "?";
  // Top-row items keep a 44px hit area (touch laptops; e2e a11y contract); labels drop to icons below 1024px.
  const topItem = (d: Dest) => {
    const active = d.key === "more" ? MORE.match(pathname) && !topItems.some((p) => p.key !== "more" && p.match(pathname)) : d.match(pathname);
    const Icon = d.icon;
    return (
      <li key={d.key}>
        <Link
          href={d.key === "more" || d.key === "inbox" || d.key === "sessions" ? d.href : hrefFor(d)}
          aria-current={active ? "page" : undefined}
          aria-label={d.key === "alerts" ? `Alerts${badgeLabel}` : d.key === "sessions" && sessionsNeed ? `Sessions, ${sessionsNeed} need you` : d.label}
          aria-haspopup={d.key === "sessions" ? "dialog" : undefined}
          data-testid={d.key === "sessions" ? "sessions-top" : undefined}
          onClick={
            d.key === "sessions"
              ? (e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                  e.preventDefault();
                  openSessions();
                }
              : undefined
          }
          title={d.label}
          className={cx(
            "relative flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-[8px] px-2 text-[0.875rem] lg:px-2.5",
            active ? "bg-surface-2 font-semibold text-text" : "text-muted hover:bg-surface-2 hover:text-text",
          )}
        >
          <span className="relative">
            <Icon className={cx("h-[18px] w-[18px]", active ? "text-accent" : "")} />
            {d.key === "alerts" ? badge : null}
            {d.key === "sessions" && sessionsNeed ? (
              <span aria-hidden="true" data-dynamic className="atlas-bar-badge">
                {sessionsNeed > 9 ? "9+" : sessionsNeed}
              </span>
            ) : null}
          </span>
          <span aria-hidden="true" className="hidden lg:inline">
            {d.label}
          </span>
        </Link>
      </li>
    );
  };
  const mod = useModKey();
  const [sidebarCollapsed, toggleSidebar] = useSidebarCollapsed();
  const crumbs = breadcrumbFor(pathname);
  const newPrimary = () => {
    setNewMenu(false);
    if (canWork) setCapturing(true);
    else if (canChat) window.dispatchEvent(new CustomEvent(NEW_CHAT_EVENT, { detail: { areaId: composer.areaId } }));
  };

  return (
    <div className="jv-shell min-h-dvh" data-sidebar={sidebarCollapsed ? "collapsed" : "open"} data-sidebar-tree={canWork ? "on" : "off"}>
      {/* Desktop (≥1024): Arc-style left sidebar (D1). Tablet keeps the top row, phones the bottom bar. */}
      <Suspense fallback={null}>
        <Sidebar collapsed={sidebarCollapsed} onToggle={toggleSidebar} unread={unread} canWork={canWork} canChat={canChat} />
      </Suspense>
      {/* Phone top row (objects plan): Areas, then Home · Tasks · Make, then alerts and you. Chat pages keep their own top. */}
      {!pathname.startsWith("/chat") ? (
        <header className="jv-phone-top sm:hidden">
          <nav aria-label="Main" className="jv-phone-top-row">
            <Link href={hasAreas ? "/areas" : "/more"} aria-label={hasAreas ? "Areas" : "More"} className="jv-phone-icon">
              <MenuIcon className="h-6 w-6" />
            </Link>
            <ul className="jv-seg" role="list">
              {segItems.map((d) => {
                const active = d.match(pathname);
                return (
                  <li key={d.key} className="min-w-0 flex-1">
                    <Link href={d.href} aria-current={active ? "page" : undefined} className="jv-seg-item">
                      <span>{d.label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
            <Link
              href="/alerts"
              aria-label={`Alerts${badgeLabel}`}
              aria-current={pathname.startsWith("/alerts") ? "page" : undefined}
              className="jv-phone-icon"
            >
              <span className="relative">
                <BellIcon className="h-6 w-6" />
                {badge}
              </span>
            </Link>
            <Link
              href="/more"
              aria-label="More"
              title={userName}
              aria-current={MORE.match(pathname) && !pathname.startsWith("/alerts") ? "page" : undefined}
              className="jv-phone-icon"
            >
              <span aria-hidden="true" className="jv-phone-avatar">
                {initials}
              </span>
            </Link>
          </nav>
        </header>
      ) : null}
      {/* Tablet: one top row (§5). Desktop: the page header bar (breadcrumb + page actions) beside the sidebar. */}
      <header className="hidden border-b border-line bg-surface sm:block">
        <div className="flex h-11 items-center gap-1 px-2 lg:px-3">
          <nav aria-label="Primary" className="flex min-w-0 flex-1 items-center gap-1">
            <Link
              href="/home"
              aria-label="Atlas home"
              className="mr-1 flex min-h-11 min-w-11 items-center justify-center gap-2 px-1.5 text-[0.9375rem] font-bold tracking-[-0.01em] lg:hidden"
            >
              <AtlasMark className="brand-mark" tone="tide" alive />
              <span className="hidden xl:inline">Atlas</span>
            </Link>
            {/* At large text the row can outgrow a tablet: it scrolls within itself rather than widening the page (the padding keeps focus rings unclipped). */}
            <ul className="flex min-w-0 items-center gap-0.5 -my-1 overflow-x-auto py-1 [scrollbar-width:none] lg:hidden">{topItems.map(topItem)}</ul>
            <Suspense fallback={null}>
              <HeaderCrumbs base={crumbs} canWork={canWork} chevron={<ChevronIcon className="h-3.5 w-3.5 shrink-0 text-muted" />} />
            </Suspense>
            <span className="flex-1" />
          </nav>
          {/* Desktop: the Ask dock sits in the top row, so nothing floats over page content.
              It's a command/search field, not navigation, so it lives in its own search landmark. */}
          {!pathname.startsWith("/chat") ? (
            <div
              role="search"
              aria-label="Ask Atlas"
              className="jv-dock-inline mx-2 hidden w-[clamp(220px,30vw,420px)] min-w-0 lg:block"
              data-testid="dock-top"
            >
              <CommandDock variant="dock" />
            </div>
          ) : null}
          <button
            type="button"
            onClick={() => window.dispatchEvent(new Event(OPEN_SEARCH_EVENT))}
            aria-label={`Search (${shortcutLabel(mod, "K")})`}
            title={`Search (${shortcutLabel(mod, "K")})`}
            className={cx(
              "gc-shell-search inline-flex min-h-11 min-w-11 items-center justify-center rounded-[8px] text-muted hover:bg-surface-2 hover:text-text",
              !pathname.startsWith("/chat") && "lg:hidden",
            )}
          >
            <SearchIcon className="h-[18px] w-[18px]" />
          </button>
          {canWork || canChat ? (
            <div className="relative flex items-center">
              <button
                type="button"
                onClick={newPrimary}
                aria-label={canWork ? "New capture" : "New chat"}
                className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-l-[8px] border border-line bg-surface px-3 text-[0.8125rem] font-medium text-text hover:border-line-strong hover:bg-surface-2"
              >
                <PlusIcon className="h-4 w-4" />
                <span className="hidden lg:inline">New</span>
              </button>
              <button
                type="button"
                onClick={() => setNewMenu((o) => !o)}
                aria-label="More new options"
                aria-haspopup="menu"
                aria-expanded={newMenu}
                className="-ml-px inline-flex min-h-11 min-w-11 items-center justify-center rounded-r-[8px] border border-line bg-surface text-muted hover:border-line-strong hover:bg-surface-2 hover:text-text"
              >
                <ChevronIcon className="h-3.5 w-3.5 rotate-90" />
              </button>
              {newMenu ? (
                <div
                  role="menu"
                  aria-label="New"
                  className="absolute top-full right-0 z-50 mt-1 w-44 rounded-[10px] border border-line bg-surface p-1 shadow-[var(--sh2,var(--shadow))]"
                >
                  {canWork ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setNewMenu(false);
                        setCapturing(true);
                      }}
                      className="flex min-h-11 w-full items-center rounded-[8px] px-2.5 text-left text-sm hover:bg-surface-2"
                    >
                      Capture
                    </button>
                  ) : null}
                  {canChat ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setNewMenu(false);
                        window.dispatchEvent(new CustomEvent(NEW_CHAT_EVENT, { detail: { areaId: composer.areaId } }));
                      }}
                      className="flex min-h-11 w-full items-center rounded-[8px] px-2.5 text-left text-sm hover:bg-surface-2"
                    >
                      Chat
                    </button>
                  ) : null}
                  {/* On /areas (WorkView, which listens for NEW_WORK_EVENT) the in-page "+ New" is phone/tablet only,
                      so the header menu carries its kinds. Timeline/Dashboard/Map have no creation handler. */}
                  {canWork && pathname === "/areas"
                    ? (["thread", "project", "area"] as const).map((kind) => (
                        <button
                          key={kind}
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setNewMenu(false);
                            window.dispatchEvent(new CustomEvent(NEW_WORK_EVENT, { detail: { kind } }));
                          }}
                          className="flex min-h-11 w-full items-center rounded-[8px] px-2.5 text-left text-sm hover:bg-surface-2"
                        >
                          {kind === "thread" ? "Task" : kind === "project" ? "Project" : "Area"}
                        </button>
                      ))
                    : null}
                </div>
              ) : null}
            </div>
          ) : null}
          <Link
            href={hrefFor(SETTINGS)}
            aria-label={`Settings · ${online ? "online" : "offline"} · ${userName}`}
            aria-current={SETTINGS.match(pathname) ? "page" : undefined}
            title={online ? `Online · ${userName}` : "Offline"}
            className="relative ml-1 inline-flex min-h-11 min-w-11 items-center justify-center"
          >
            <span
              aria-hidden="true"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-surface-2 text-[11px] font-bold text-text ring-1 ring-line"
            >
              {initials}
            </span>
            <span aria-hidden="true" className={cx("absolute right-1.5 bottom-1.5 h-2 w-2 rounded-full ring-2 ring-surface", online ? "bg-ok" : "bg-warn")} />
          </Link>
        </div>
      </header>

      <main id="main" ref={mainRef} tabIndex={-1} className="pb-nav min-w-0 outline-none">
        {!online ? (
          <div role="status" className="k-offline sticky top-0 z-30">
            You’re offline. Showing last-known data; changes and home controls are paused.
          </div>
        ) : null}
        {children}
      </main>
      {canWork ? (
        <Suspense fallback={null}>
          <GlobalCoordinator />
        </Suspense>
      ) : null}
      {/* Tablet / desktop: bottom-centre command dock (§5). Chat has its own composer there. */}
      {!pathname.startsWith("/chat") ? (
        <div className="gc-tablet-dock pointer-events-none fixed inset-x-0 bottom-3 z-40 hidden justify-center px-4 sm:flex lg:hidden">
          <div className="pointer-events-auto w-full max-w-[520px]">
            <CommandDock variant="dock" />
          </div>
        </div>
      ) : null}
      <Suspense fallback={null}>
        <ComposerRouteWatcher />
      </Suspense>
      <SearchDialog
        open={searchOpen}
        initialMode={paletteMode}
        onClose={() => {
          setSearchOpen(false);
          window.dispatchEvent(new Event(OVERLAY_CLOSED_EVENT));
        }}
      />
      <WorkflowStartHost />
      {canWork ? <QuickActionsHost /> : null}
      {canWork ? <SessionsSheetHost /> : null}
      {capturing && canWork ? <CaptureDialog onClose={() => setCapturing(false)} /> : null}

      {/* Phone bottom bar (objects plan): the orb (jump to anything), the Atlas pill with its live line, the area
          switch and Sessions. The pill is the coordinator's tray, seated in the middle slot by phone CSS. */}
      <nav aria-label="Primary" className="atlas-bar safe-bottom fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface/95 backdrop-blur sm:hidden">
        <ul className="mx-auto flex max-w-xl items-center gap-1 px-1.5">
          <li key="dock" className="gc-phone-orb atlas-bar-orb">
            <CommandDock variant="bar" />
          </li>
          <li className="atlas-pill-slot min-w-0 flex-1">{canWork || canChat ? <PillFallback href={canWork ? "/chief" : "/chat"} /> : null}</li>
          {canWork ? (
            <>
              <li className="shrink-0">
                <AreaSwitch />
              </li>
              <li className="shrink-0">
                <SessionsButton enabled={canWork} />
              </li>
            </>
          ) : null}
        </ul>
      </nav>
    </div>
  );
}
