"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/client/api";
import type { ActivityItem } from "@/lib/activity";
import type { ItemsResponse, WorkItem } from "@/lib/work";
import { relativeTime } from "@/lib/time";
import { sortByUrgency } from "@/lib/cw-decisions";
import { coordinatorStatus } from "@/lib/coordinator/status";
import { runStatus, sinceRunCounts } from "@/lib/coordinator/run-card";
import type { Decision } from "@/lib/cw-decisions";
import type { RunEvent } from "@/lib/cw-runs";
import { changeLabel } from "@/lib/coordinator/item-card";
import { ItemCard, useItemCardData, type ItemCardData } from "./cards/ItemCard";
import { BoltIcon, ChevronIcon, ExpandIcon } from "@/components/icons";
import { pageContext } from "@/lib/coordinator/page-context";
import { sessionIdFromRoute } from "@/lib/composer-target";
import { usePanelOwner } from "@/lib/client/panel-owner";
import { AgentChip } from "@/components/agents/AgentChip";
import { WhileAwayCard } from "@/components/agents/WhileAwayCard";
import {
  COORDINATOR_COMPOSE_EVENT,
  COORDINATOR_PINNED_THREAD,
  COORDINATOR_STOP_EVENT,
  OPEN_COORDINATOR_EVENT,
  OPEN_PALETTE_EVENT,
  OVERLAY_CLOSED_EVENT,
} from "@/components/navigation/commands";
import { CoordinatorThread, type CoordinatorResponse } from "./CoordinatorThread";
import { CHIEF_THREAD, type ThreadSelection } from "@/lib/coordinator/thread";
import { QuickActionChips } from "@/components/quick-actions/QuickActionChips";
import { COORDINATOR_PROMPT, QUICK_ACTION_MANAGE, type QuickActionContext } from "@/lib/quick-actions";
import { useCoordinatorThings } from "./useCoordinatorThings";
import { pickTrayLine, type PriorityLine } from "@/lib/coordinator/things";
import type { DynamicCard, DynamicResponse } from "@/lib/jarvis-ui/dynamic";
import { useSmartSettings } from "@/components/smart/AssistantText";
import { DynamicSurface } from "@/components/smart/DynamicSurface";
import { useCurrentScope } from "@/components/navigation/AtlasBar";
import { areaColor } from "@/lib/area-color";
import { AnchoredMenu, Button, SectionHeader, SheetHandle, useAnchoredMenu, useNow, useSheetDrag, useToast } from "@/components/ui";
import type { ComposeScope } from "@/lib/coordinator/compose";
import type { CoordinatorRunRow } from "@/lib/coordinator/runs-view";
import { WORK_RANK, workStateOfRun } from "@/lib/work-words";
import { NeedsPanel } from "./needs/NeedsPanel";
import { DecisionReceiptLine, DecisionRow } from "@/components/decisions/DecisionBlock";
import { DecisionFlowContext, useDecisionFlowController, type DecisionFlow } from "@/components/decisions/useAnswerDecision";
import { viewOfDecision } from "@/lib/decision-view";
import { useCoordinatorDecisions } from "./needs/useCoordinatorDecisions";
import { TaskList } from "@/components/tasks/TaskList";
import { Suggestions } from "@/components/tasks/Suggestions";
import { RunCard } from "./running/RunCard";
import { useCoordinatorRuns, useMarkLooked, useResumeAll } from "./running/useCoordinatorRuns";
// The design library's sleek density tier, right before this panel's own styles (see the file's header).
import "@/components/ui/density.css";
import "./coordinator.css";

const clamp = (width: number) => Math.min(520, Math.max(300, width));
const subscribeWide = (cb: () => void) => {
  const m = window.matchMedia("(min-width: 900px)");
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};
const getWide = () => window.matchMedia("(min-width: 900px)").matches;
/**
 * Two tabs: Chat, and Tasks (In flight, scoped to this bot: for Atlas, every channel). Tasks also holds
 * what Needs you and Activity used to: the decision that was opened (its answer card), approvals that are not on a
 * task, and what Atlas changed, with Undo.
 */
type Tab = "chat" | "tasks";
const TAB_KEYS: Record<string, Tab> = { t: "tasks", n: "tasks", r: "tasks", a: "tasks", c: "chat" };
/** Where the older surfaces pointed (a tray line, a catch-up chip, a deep link): everything but Chat is under Tasks now. */
const tabOf = (target: string | null | undefined): Tab | null =>
  target === "chat" ? "chat" : target === "needs" || target === "running" || target === "changes" || target === "tasks" ? "tasks" : null;
const typingIn = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
const ASK_PAGE = "Help me understand this page and suggest the next action.";

/** Which section of its tab each catch-up chip is about (the `data-land` values the panels carry). */
const LAND: Record<string, string> = { decisions: "new", failed: "needs", stuck: "needs", waiting: "needs", finished: "done", runs: "working" };
/** Where Atlas is the page itself (Expand). */
export const CHIEF_PATH = "/chief";
/** One host in AppShell, independent of page navigation. No sends without owner action. */
export function GlobalCoordinator() {
  const pathname = usePathname();
  const search = useSearchParams();
  const pageKey = pathname + "?" + search.toString();
  const wide = useSyncExternalStore(subscribeWide, getWide, () => false);
  const chat = pathname === "/chat" || pathname.startsWith("/chat/");
  // Expand: on /chief this same panel is the page. It is not a second copy, so the thread keeps its place, the draft
  // and the run's one stream; only its size changes.
  const full = pathname === CHIEF_PATH;
  /** The last page this shell showed that was not /chief (null: /chief is where this visit began). */
  const cameFrom = useRef<string | null>(pathname === CHIEF_PATH ? null : pageKey);
  const router = useRouter();
  const [open, setOpen] = useState(true);
  const [width, setWidth] = useState(360);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [side, setSide] = useState<Exclude<Tab, "chat">>("tasks");
  const [chatExpandedOn, setChatExpandedOn] = useState<string | null>(null);
  const [removedOn, setRemovedOn] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("chat");
  /** On /chief (phone) search or Manage quick actions is over the sheet: it is closed, not gone, until that closes. */
  const [covered, setCovered] = useState(false);
  // /chief?thread=pinned: the pinned thread's own address was asked for (the /chat/<id> redirect). The panel shows
  // that thread, whatever earlier thread it was on, and the address goes back to plain /chief.
  const wantsPinned = full && search.get("thread") === "pinned";
  const [seenWantsPinned, setSeenWantsPinned] = useState(false);
  if (wantsPinned !== seenWantsPinned) {
    setSeenWantsPinned(wantsPinned);
    if (wantsPinned) setTab("chat");
  }
  useEffect(() => {
    if (!wantsPinned) return;
    window.dispatchEvent(new Event(COORDINATOR_PINNED_THREAD));
    // A message link ("/chat/<id>#msg-<id>") keeps its target: the thread opens that message.
    router.replace(CHIEF_PATH + (window.location.hash.startsWith("#msg-") ? window.location.hash : ""));
  }, [wantsPinned, router]);
  const [draft, setDraft] = useState("");
  /** A message sent from Home's Atlas call-out, waiting for Atlas thread to be on screen. */
  const [outbox, setOutbox] = useState<{ id: number; text: string } | null>(null);
  const outboxSent = useCallback((id: number) => setOutbox((o) => (o?.id === id ? null : o)), []);
  // Kept here with the draft: the phone sheet unmounts the thread when it closes, and the draft must come back in
  // the thread it was written for.
  const [thread, setThread] = useState<ThreadSelection>(CHIEF_THREAD);
  /** The chip in the one composer: what the next message is about (a run to steer, retry or ask about, a decision). */
  const [scope, setScope] = useState<ComposeScope | null>(null);
  /** D-n / R-n a tray tap, deep link or chip opened (the panel starts on it). */
  const [focusRef, setFocusRef] = useState<{ tab: Tab; ref?: string; n: number } | null>(null);
  const [chatSince, setChatSince] = useState<string | null>(null);
  const gPending = useRef(false);
  const host = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  // A chip with nothing typed after it was not taken up: it does not wait for the next time the composer is opened,
  // or follow the owner to another page. With words typed, the chip and the draft are kept together.
  const untouched = useRef(true);
  useEffect(() => {
    untouched.current = !draft.trim();
  });
  const dropIdleScope = () => {
    if (untouched.current) setScope(null);
  };
  /** Every way the phone sheet closes (grab bar, drag, Collapse, Escape, a tap outside) goes through here. */
  const closePhone = () => {
    dropIdleScope();
    if (full) return leaveFull();
    setPhoneOpen(false);
  };
  // The phone sheet has one height: its grab bar (and header) drag it down to close; a tap on the bar closes too.
  const sheetDrag = useSheetDrag({
    panel: dialog,
    full: true,
    onClose: closePhone,
    heights: () => {
      const h = dialog.current?.getBoundingClientRect().height ?? window.innerHeight;
      return { half: h, full: h };
    },
  });
  const ids = useId();
  const { things, line: priority, awayLine, markSeen, error } = useCoordinatorThings();
  const smart = useSmartSettings();
  const requestedCard = search.get("smartCard");
  const dynamic = useQuery({
    queryKey: ["smart-dynamic", requestedCard],
    queryFn: () => api.get<DynamicResponse>(`/api/smart/dynamic${requestedCard ? `?card=${encodeURIComponent(requestedCard)}` : ""}`),
    enabled: smart.data?.enabled === true,
    staleTime: 60_000,
    refetchInterval: 60_000,
    retry: false,
  });
  const [activeCard, setActiveCard] = useState<DynamicCard>();
  const [snoozed, setSnoozed] = useState<string[]>([]);
  const cwDecisions = useCoordinatorDecisions();
  // One answer flow for the whole panel: a decision answered from a row in Chat, from the composer or under Needs
  // you leaves the same receipt with the same Undo.
  const decisionFlow = useDecisionFlowController();
  const cwRuns = useCoordinatorRuns();
  const { mutate: markLooked } = useMarkLooked();
  const now = useNow();
  // Needs you = open D-n rows + run approvals / workflow proposals + stalled runs: the same things, and the same
  // number, that Today and the sidebar call "Needs you". Stalled runs get one compact line each here and their
  // full row (log, steer, stop) under Activity.
  const otherAsks = things.decisions.filter((e) => !/^(item|decision|stalled):/.test(e.key));
  const stalledAsks = things.decisions.filter((e) => e.key.startsWith("stalled:"));
  const needsCount = cwDecisions.data ? cwDecisions.data.counts.open + otherAsks.length + stalledAsks.length : things.needsYou;
  // Hermes/job runs and failing PR checks have no R-n row: keep them reachable under Activity.
  const runRows = cwRuns.data?.runs ?? [];
  const cwRunIds = new Set(runRows.map((r) => r.id));
  const otherRuns = [...things.running, ...things.failing.filter((f) => !things.running.some((r) => r.id === f.id))].filter((r) => !cwRunIds.has(r.id));
  const stillFailing = new Set(things.failing.map((f) => f.id));
  const topDecision = sortByUrgency(
    (cwDecisions.data?.decisions ?? []).filter((d) => d.state === "open"),
    new Date(now),
  )[0];
  // One honest status for the tray, the strip and the tab badges (lib/coordinator/status.ts).
  const status = coordinatorStatus({
    needs: needsCount,
    topQuestion: topDecision?.question ?? otherAsks[0]?.question,
    topRef: topDecision?.ref,
    runs: runRows,
    otherRuns: otherRuns.filter((r) => r.state !== "failed" || stillFailing.has(r.id)),
    finished: things.doneUnseen,
    lastLooked: cwRuns.data?.lastLooked.running,
    now,
  });
  // Smart cards never displace a new failure or something waiting on the owner; the away digest keeps its own line.
  const cardBase: PriorityLine = {
    ...priority,
    state: status.state === "failed" ? "failing" : status.state === "needs" ? "needs" : "idle",
  };
  const line = pickTrayLine(cardBase, awayLine ? [] : (dynamic.data?.cards ?? []), snoozed);
  const tray = line.card
    ? { state: "card", tone: line.tone, dot: line.dot, text: line.card.line.text, rest: "" }
    : awayLine
      ? { state: priority.state === "failing" ? "failed" : priority.state, tone: priority.tone, dot: priority.dot, text: priority.text, rest: "" }
      : { state: status.state, tone: status.tone, dot: status.dot, text: status.text, rest: status.rest };
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("jarvis.smart.snoozed") ?? "null") as { day?: string; ids?: string[] } | null;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- day-scoped browser preference
      setSnoozed(saved?.day === dynamic.data?.today && Array.isArray(saved?.ids) ? saved.ids : []);
    } catch {
      /* optional */
    }
  }, [dynamic.data?.today]);
  const dismissCard = () => {
    if (!activeCard) return;
    const ids = [...snoozed, activeCard.id];
    setSnoozed(ids);
    setActiveCard(undefined);
    try {
      localStorage.setItem("jarvis.smart.snoozed", JSON.stringify({ day: dynamic.data?.today, ids }));
    } catch {
      /* optional */
    }
  };
  const info = useQuery({
    queryKey: ["work", "coordinator", "global"],
    queryFn: () => api.get<(CoordinatorResponse & { scope: "global" }) | { area: null }>("/api/work/coordinator/global"),
    refetchInterval: 30_000,
  });
  const selected = pathname.startsWith("/areas") || pathname.startsWith("/work") ? (search.get("item") ?? search.get("node")) : null;
  const sessionId = sessionIdFromRoute(pathname);
  const items = useQuery({ queryKey: ["work", "items", false], queryFn: () => api.get<ItemsResponse>("/api/work/items"), enabled: !!selected || !!sessionId });
  const chain: WorkItem[] = [];
  const selectedId = selected ?? (sessionId ? items.data?.items.find((i) => i.sessionId === sessionId)?.id : null);
  if (selectedId) {
    const byId = new Map((items.data?.items ?? []).map((i) => [i.id, i]));
    const visited = new Set<string>();
    for (let current = byId.get(selectedId); current && !visited.has(current.id); current = current.parentId ? byId.get(current.parentId) : undefined) {
      visited.add(current.id);
      chain.unshift(current);
    }
  }
  const area = chain[0]?.parentId === null ? chain[0] : null;
  const context =
    sessionId && (!items.isSuccess || (selectedId && !area))
      ? null
      : pageContext(pathname, search.toString(), {
          area: area ? { ...area, aiPolicy: area.settings?.aiPolicy } : null,
          item: chain.at(-1),
          parents: chain.slice(1, -1).map((i) => i.title),
        });
  // On /chief the page is this conversation: there is no other page to tell it about.
  const attached = full || removedOn === pageKey ? null : context;
  const quickContext: QuickActionContext = { areaId: area?.id, areaTitle: context && area ? area.title : undefined, pageLabel: context?.label, path: pathname };
  const panelOwner = usePanelOwner();
  // A chat panel owning the right side collapses the rail to its strip; an explicit open on this page still wins.
  const expanded = full || (open && (!(chat && panelOwner) || chatExpandedOn === pageKey));
  const railWidth = expanded ? width : 54;
  /** Wide and full: the conversation and a side column (Needs you / Activity) are on screen together. */
  const split = full && wide;
  // Leaving the full view goes back to where the owner came from. That is only known when this shell showed a page
  // before /chief; opened directly (a link, a new tab, a reload) whatever is behind it in the browser's history is
  // not ours to go back to, so Leave goes to Today.
  const leaveFull = () => (cameFrom.current ? router.back() : router.push("/home"));
  const saveOpen = (value: boolean) => {
    setOpen(value);
    try {
      localStorage.setItem("jarvis.gc.open", String(value));
    } catch {
      /* storage optional */
    }
  };
  const saveWidth = (value: number) => {
    const next = clamp(value);
    setWidth(next);
    try {
      localStorage.setItem("jarvis.gc.width", String(next));
    } catch {
      /* storage optional */
    }
  };
  const show = () => {
    setActiveCard(undefined);
    saveOpen(true);
    setChatExpandedOn(pageKey);
    setPhoneOpen(true);
  };
  const selectTab = (next: Tab) => {
    setTab(next);
    if (next !== "chat") setSide(next);
    if (next === "tasks") markSeen();
  };
  // A catch-up chip lands on the part of the tab it was about ("2 finished" on Finished, "2 new decisions" on New),
  // marked for a moment. The tab may still be drawing, so look for it over a few frames — inside THIS panel only
  // (another Running/Needs list can be on the page), and every pending frame/timer is cancelled on the next landing
  // or on unmount.
  const landing = useRef<{ raf: number; timer: number; el: HTMLElement | null }>({ raf: 0, timer: 0, el: null });
  const stopLanding = () => {
    const l = landing.current;
    cancelAnimationFrame(l.raf);
    window.clearTimeout(l.timer);
    l.el?.removeAttribute("data-landed");
    landing.current = { raf: 0, timer: 0, el: null };
  };
  useEffect(() => stopLanding, []);
  const land = (about?: string) => {
    const section = about ? LAND[about] : undefined;
    stopLanding();
    if (!section) return;
    let tries = 0;
    const look = () => {
      const el = host.current?.querySelector<HTMLElement>(`[data-land="${section}"]`);
      if (!el) {
        if (tries++ < 20) landing.current.raf = requestAnimationFrame(look);
        return;
      }
      el.scrollIntoView?.({ block: "start" });
      el.setAttribute("data-landed", "");
      // As long as the jv-flash animation on [data-landed] (run-card.css), then the mark goes.
      const ms = Number.parseFloat(getComputedStyle(el).animationDuration) * 1000 || 1800;
      landing.current = { raf: 0, el, timer: window.setTimeout(stopLanding, ms + 100) };
    };
    landing.current.raf = requestAnimationFrame(look);
  };
  const openAt = (next: Tab, ref?: string) => {
    show();
    selectTab(next);
    setFocusRef((f) => ({ tab: next, ref, n: (f?.n ?? 0) + 1 }));
  };
  const showPriority = () => {
    if (line.card) {
      show();
      setActiveCard(line.card);
    } else if (awayLine) {
      show();
      setTab("chat");
    } else openAt(tabOf(status.target.tab) ?? "chat", status.target.ref);
  };
  // A prompt written into the composer from outside it (a quick action, the palette, "Ask about this page") is a
  // whole message of its own. The chip an earlier Steer / Ask left behind is not about it, and from the collapsed
  // tray that chip is not even on screen, so it never rides along.
  const newDraft = (value: string) => {
    setScope(null);
    setDraft(value.slice(0, 8000));
  };
  const prefill = (value: string) => {
    setActiveCard(undefined);
    setTab("chat");
    newDraft(value);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const input = host.current?.ownerDocument.querySelector<HTMLTextAreaElement>('[data-testid="gc-input"]');
        input?.focus();
        input?.setSelectionRange(input.value.length, input.value.length);
      }),
    );
  };
  const onRef = (ref: string) => openAt("tasks", ref);
  const focusComposer = () =>
    requestAnimationFrame(() =>
      requestAnimationFrame(() => host.current?.ownerDocument.querySelector<HTMLTextAreaElement>('[data-testid="gc-input"]')?.focus()),
    );
  // One composer: Steer, Reply, Retry and "ask about this" on any row put that thing's chip in the Chat composer
  // and hand over the keyboard. Nothing is sent until the owner sends it there.
  const compose = (next: ComposeScope) => {
    setActiveCard(undefined);
    setTab("chat");
    setScope(next);
    focusComposer();
  };
  // Stop is the one action that does not go through the composer: it is confirmed on the row, then the request is
  // sent as the same one-line command. With no conversation to send it through, it is written into the composer.
  const commandRef = useRef<((text: string) => Promise<unknown>) | null>(null);
  const stopRun = async (run: CoordinatorRunRow) => {
    const line = `Stop ${run.ref} (${run.title}) and its sub-agents.`;
    if (commandRef.current) await commandRef.current(line);
    else prefill(line);
  };
  // Item and project cards (changes under Activity and under a reply) read live state while the panel is on screen.
  const cardData = useItemCardData(wide ? open : phoneOpen);
  // What a reply mentions, as rows under it in Chat: open decisions first, then runs by how much they need a look.
  const openDecision = (ref: string) => (cwDecisions.data?.decisions ?? []).find((x) => x.ref === ref && x.state === "open");
  const runByRef = (ref: string) => runRows.find((r) => r.ref === ref);
  // "Something else…" on a decision: its chip goes into the composer, and what is typed there is recorded as the
  // answer (a risk-flagged decision takes a second send).
  const askDecision = (ref: string, question: string) => compose({ kind: "answer", ref, title: question, risky: !!openDecision(ref)?.risk.length });
  const answerDecision = async (target: ComposeScope, text: string, confirmed: boolean) => {
    const decision = target.ref ? openDecision(target.ref) : undefined;
    if (!decision) {
      decisionFlow.toast(`${target.ref ?? "That decision"} is no longer open.`, "warn");
      return false;
    }
    return !!(await decisionFlow.answer(viewOfDecision(decision), text, { confirmed }));
  };
  const mentions = {
    rank: (ref: string) => {
      if (ref.startsWith("D-")) return openDecision(ref) ? -1 : null;
      const run = runByRef(ref);
      return run ? WORK_RANK[workStateOfRun(runStatus(run, now).key)] : null;
    },
    render: (ref: string) => {
      const decision = ref.startsWith("D-") ? openDecision(ref) : undefined;
      if (decision) return <MentionedDecision decision={decision} flow={decisionFlow} now={now} onOpen={onRef} onAsk={askDecision} />;
      const run = runByRef(ref);
      return run ? (
        <MentionedRun
          run={run}
          runs={runRows}
          events={cwRuns.data?.events ?? []}
          decisions={cwDecisions.data?.decisions}
          onCompose={compose}
          onStop={stopRun}
          onRef={onRef}
        />
      ) : null;
    },
  };
  const cardHooks: CardHooks = { data: cardData, onRef, onAsk: (title) => compose({ kind: "ask", title }) };
  const onPanelKey = (e: ReactKeyboardEvent) => {
    if (typingIn(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (gPending.current) {
      gPending.current = false;
      const next = TAB_KEYS[e.key];
      if (next) {
        e.preventDefault();
        setActiveCard(undefined);
        selectTab(next);
        requestAnimationFrame(() => document.getElementById(`${ids}-${next}`)?.focus());
      }
      return;
    }
    if (e.key === "g") {
      gPending.current = true;
      setTimeout(() => (gPending.current = false), 1200);
    }
  };
  const hide = () => {
    if (full) return leaveFull();
    if (wide) {
      dropIdleScope();
      saveOpen(false);
      setChatExpandedOn(null);
    } else closePhone();
  };
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- page-scoped opt-out and sheet/strip reset on navigation
    setRemovedOn(null);
    setChatExpandedOn(null);
    setPhoneOpen(pathname === CHIEF_PATH);
    setCovered(false);
    if (pathname !== CHIEF_PATH) cameFrom.current = pageKey;
    if (untouched.current) setScope(null);
  }, [pageKey, pathname]);
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate browser preferences after SSR
      setOpen(localStorage.getItem("jarvis.gc.open") !== "false");
      const saved = Number(localStorage.getItem("jarvis.gc.width"));
      if (saved && Number.isFinite(saved)) setWidth(clamp(saved));
    } catch {
      /* storage optional */
    }
  }, []);
  useEffect(() => {
    const onOpen = () => {
      setActiveCard(undefined);
      setTab("chat");
      setOpen(true);
      setChatExpandedOn(pageKey);
      setPhoneOpen(true);
      try {
        localStorage.setItem("jarvis.gc.open", "true");
      } catch {
        /* optional */
      }
    };
    // ⌘K quick action: open the rail/sheet and fill the composer. Never sends.
    const onPrompt = (e: Event) => {
      const detail = (e as CustomEvent<{ text?: string; target?: "chief"; send?: boolean }>).detail;
      const value = detail?.text;
      if (typeof value !== "string") return;
      // Home's Atlas call-out: the owner pressed Send there, so it goes to Atlas thread as typed. The draft stays.
      if (detail.send && detail.target === "chief") {
        if (!value.trim()) return;
        onOpen();
        setThread(CHIEF_THREAD);
        setScope(null);
        setOutbox({ id: Date.now(), text: value.trim().slice(0, 8000) });
        return;
      }
      if (detail.target !== "chief" && document.querySelector('[data-testid="coordinator-pane"]')) return; // an open area pane takes ordinary quick actions
      onOpen();
      setTab("chat");
      if (detail.target === "chief") setThread(CHIEF_THREAD);
      setScope(null);
      // Explicit palette Ask belongs to the pinned Chief thread. Stage it without losing an existing draft.
      setDraft((old) => (detail.target === "chief" && old.trim() ? `${old}\n\n${value}` : value.slice(0, 8000)));
      requestAnimationFrame(() =>
        requestAnimationFrame(() => host.current?.ownerDocument.querySelector<HTMLTextAreaElement>('[data-testid="gc-input"]')?.focus()),
      );
    };
    // The phone sheet is a native modal (top layer, rest of the app inert): close it so the
    // app-shell palette and "Manage quick actions" dialog are reachable. Close the native
    // top layer synchronously, before either destination tries to focus its input.
    const onManage = () => {
      dialog.current?.close();
      if (untouched.current) setScope(null);
      // On /chief the sheet is the page: it steps aside with its thread still mounted (the thread it is on, its
      // attachments and its place are kept) and comes back when the overlay closes.
      if (pathname === CHIEF_PATH) setCovered(true);
      else setPhoneOpen(false);
    };
    const onOverlayClosed = () => setCovered(false);
    window.addEventListener(OPEN_COORDINATOR_EVENT, onOpen);
    window.addEventListener(COORDINATOR_PROMPT, onPrompt);
    window.addEventListener(QUICK_ACTION_MANAGE, onManage);
    window.addEventListener(OPEN_PALETTE_EVENT, onManage);
    window.addEventListener(OVERLAY_CLOSED_EVENT, onOverlayClosed);
    return () => {
      window.removeEventListener(OVERLAY_CLOSED_EVENT, onOverlayClosed);
      window.removeEventListener(OPEN_COORDINATOR_EVENT, onOpen);
      window.removeEventListener(COORDINATOR_PROMPT, onPrompt);
      window.removeEventListener(QUICK_ACTION_MANAGE, onManage);
      window.removeEventListener(OPEN_PALETTE_EVENT, onManage);
    };
  }, [pageKey, pathname]);
  useEffect(() => {
    const shell = host.current?.closest<HTMLElement>(".jv-shell");
    shell?.style.setProperty("--gc-w", `${wide && !full ? railWidth : 0}px`);
    if (tray.dot) shell?.setAttribute("data-gc-dot", tray.dot);
    else shell?.removeAttribute("data-gc-dot");
    return () => {
      shell?.style.removeProperty("--gc-w");
      shell?.removeAttribute("data-gc-dot");
    };
  }, [wide, full, railWidth, tray.dot]);
  useEffect(() => {
    if (wide || !phoneOpen || covered) return;
    const element = dialog.current;
    const restore = document.activeElement as HTMLElement | null;
    element?.showModal(); // native modal: focus trap + inert background
    element?.querySelector<HTMLElement>("[data-gc-close]")?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      element?.close();
      document.body.style.overflow = overflow;
      restore?.focus();
    };
  }, [wide, phoneOpen, covered]);
  // The session view (/sessions/[id]) steers, replies, retries and stops through the same composer and stop command.
  const composeFromPage = useEffectEvent((next: ComposeScope) => {
    setOpen(true);
    setChatExpandedOn(pageKey);
    setPhoneOpen(true);
    compose(next);
  });
  const stopFromPage = useEffectEvent((run: CoordinatorRunRow) => {
    setOpen(true);
    setPhoneOpen(true);
    void stopRun(run);
  });
  useEffect(() => {
    const onCompose = (e: Event) => {
      const scope = (e as CustomEvent<ComposeScope | undefined>).detail;
      if (scope?.kind && typeof scope.title === "string") composeFromPage(scope);
    };
    const onStop = (e: Event) => {
      const run = (e as CustomEvent<CoordinatorRunRow | undefined>).detail;
      if (run?.ref && typeof run.title === "string") stopFromPage(run);
    };
    window.addEventListener(COORDINATOR_COMPOSE_EVENT, onCompose);
    window.addEventListener(COORDINATOR_STOP_EVENT, onStop);
    return () => {
      window.removeEventListener(COORDINATOR_COMPOSE_EVENT, onCompose);
      window.removeEventListener(COORDINATOR_STOP_EVENT, onStop);
    };
  }, []);
  const coord = search.get("coord");
  const coordRef = search.get("d") ?? search.get("r") ?? undefined;
  const openedCoord = useRef<string | null>(null);
  const openCoord = useEffectEvent((next: Tab, ref?: string) => openAt(next, ref));
  useEffect(() => {
    const key = `${coord}:${coordRef ?? ""}`;
    if (!coord || openedCoord.current === key) return;
    // Older links name Needs you, Activity or Changes: all three are under Tasks.
    const next = tabOf(coord);
    if (!next) return;
    openedCoord.current = key;
    const ref = coordRef && /^[DR]-\d{1,9}$/.test(coordRef) ? coordRef : undefined;
    // A push / notification deep link explicitly opens the sheet or rail at its target.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a deep link opens its host once per URL
    openCoord(next, ref);
  }, [coord, coordRef]);
  // Chat "Since HH:MM" divider: snapshot the previous chat look when the chat becomes visible, then mark it.
  const chatVisible = (wide ? expanded : phoneOpen) && (tab === "chat" || split) && !activeCard;
  const lookedChat = cwRuns.data?.lastLooked?.chat ?? null;
  const cwReady = cwRuns.isSuccess;
  const onChatVisible = useEffectEvent(() => {
    setChatSince(lookedChat);
    markLooked("chat");
  });
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- snapshot the previous look once per visible visit
    if (chatVisible && cwReady) onChatVisible();
  }, [chatVisible, cwReady]);
  const sinceAt = chatSince ? Date.parse(chatSince) : NaN;
  const sinceCounts = Number.isFinite(sinceAt)
    ? {
        decisions: (cwDecisions.data?.decisions ?? []).filter((x) => Date.parse(x.createdAt) > sinceAt).length,
        ...sinceRunCounts(
          runRows.filter((r) => !r.parentRunId),
          sinceAt,
        ),
      }
    : { decisions: 0, runs: 0 };
  const openedRequest = useRef<string | null>(null);
  const openRequested = useEffectEvent((card: DynamicCard) => {
    show();
    setActiveCard(card);
  });
  useEffect(() => {
    if (!requestedCard || openedRequest.current === requestedCard) return;
    const card = dynamic.data?.cards.find((c) => c.id === requestedCard);
    if (card) {
      openedRequest.current = requestedCard;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- a queued surface deep link explicitly opens its host after data arrives
      openRequested(card);
    }
  }, [requestedCard, dynamic.data]);
  const d = info.data?.area ? (info.data as CoordinatorResponse) : null;
  const asking = Math.max(0, needsCount - stalledAsks.length);
  const tabs: { id: Tab; label: string; count?: number; tone?: "bad" | "warn"; hint?: string }[] = [
    { id: "chat", label: "Chat" },
    {
      id: "tasks",
      label: "Tasks",
      // The badge counts what needs the owner, nothing else: work that went silent is Stalled, listed but not counted.
      count: asking,
      tone: status.counts.newStuck ? "bad" : asking ? "warn" : undefined,
      hint: `${asking} need you, ${status.counts.working} working, ${status.counts.stuck} stalled or failed`,
    },
  ];
  /** The decision a tray tap, a D-n chip, a deep link or a row's "Answer" opened: its card shows above the list. */
  const openRef = focusRef?.tab === "tasks" && focusRef.ref?.startsWith("D-") ? focusRef.ref : undefined;
  const interrupted = runRows.filter((r) => r.state === "interrupted" && !r.parentRunId);
  // The tray is one button with one sentence; a long press (or right-click) goes straight to a tab.
  const trayMenu = useAnchoredMenu();
  // The pill (phones) names the area the page stands in, with its dot.
  // The pill says where it stands: the area, then the project inside it when the page is in one ("Church › Sound cart").
  const trayScope = useCurrentScope(true);
  const trayArea = trayScope.area;
  const trayWhere = trayArea
    ? [trayArea.title, trayScope.scope && trayScope.scope.id !== trayArea.id ? trayScope.scope.title : null].filter(Boolean).join(" › ")
    : null;
  const trayActions = [
    { label: "Atlas", heading: true },
    ...tabs.map((t) => ({ label: t.count ? `${t.label} · ${t.count}` : t.label, onSelect: () => openAt(t.id) })),
  ];
  const shownTabs = split ? tabs.filter((t) => t.id !== "chat") : tabs;
  /** The tab that is selected: in the split view, the side column's. */
  const shownTab: Tab = split ? (tab === "chat" ? side : tab) : tab;
  const content = (
    <>
      <header className="gc-head" {...(wide ? {} : sheetDrag.zoneProps)}>
        <h2 id={`${ids}-title`}>Atlas</h2>
        {d && (!d.agent.routed || d.agent.profile !== d.agent.requested) ? <AgentChip agent={d.agent} prefix="Answers" /> : null}
        <Button
          data-gc-close
          variant="ghost"
          size="sm"
          iconOnly
          icon={<ChevronIcon className={wide ? "h-4 w-4" : "h-4 w-4 rotate-90"} />}
          className="gc-close"
          data-density-skip
          data-sheet-nodrag
          aria-label={full ? "Leave full view" : wide ? "Collapse Atlas" : "Close Atlas"}
          onClick={hide}
        >
          {full ? "Leave full view" : wide ? "Collapse" : "Close"}
        </Button>
        {!full && d ? (
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon={<ExpandIcon className="h-4 w-4" />}
            className="gc-expand"
            data-density-skip
            data-sheet-nodrag
            data-testid="gc-expand"
            onClick={() => router.push(CHIEF_PATH)}
          >
            Expand Atlas
          </Button>
        ) : null}
      </header>
      {line.card ? (
        <p className="gc-priority" data-tone={line.tone} data-dynamic={awayLine || undefined} role="status">
          {line.text}
          <Button variant="ghost" size="sm" onClick={showPriority}>
            {line.card.action}
          </Button>
        </p>
      ) : null}
      {activeCard ? (
        <DynamicSurface card={activeCard} onDismiss={dismissCard} />
      ) : (
        <>
          <div className="gc-tabs" role="tablist" aria-label="Atlas tabs">
            {shownTabs.map((t, index) => (
              <button
                type="button"
                role="tab"
                id={`${ids}-${t.id}`}
                aria-controls={`${ids}-panel-${t.id}`}
                aria-selected={shownTab === t.id}
                tabIndex={shownTab === t.id ? 0 : -1}
                key={t.id}
                onClick={() => selectTab(t.id)}
                onKeyDown={(e) => {
                  let next = index;
                  if (e.key === "ArrowRight") next = (index + 1) % shownTabs.length;
                  else if (e.key === "ArrowLeft") next = (index + shownTabs.length - 1) % shownTabs.length;
                  else if (e.key === "Home") next = 0;
                  else if (e.key === "End") next = shownTabs.length - 1;
                  else return;
                  e.preventDefault();
                  selectTab(shownTabs[next]!.id);
                  document.getElementById(`${ids}-${shownTabs[next]!.id}`)?.focus();
                }}
              >
                {t.label}
                {t.count ? (
                  <span className="gc-badge" data-tone={t.tone} title={t.hint}>
                    {t.count}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
          {info.error || error ? (
            <p role="alert" className="gc-error">
              Some of this couldn&apos;t load. Retrying automatically.
            </p>
          ) : null}
          {info.isLoading ? <p className="gc-empty">Loading…</p> : null}
          {info.isSuccess && !d ? (
            <div className="gc-empty">
              No Atlas yet: set an area&apos;s agent to chiefofstaff in <Link href="/settings/agents">Settings → Agents</Link>.
            </div>
          ) : null}
          {tabs.map((t) => (
            <div
              key={t.id}
              className={`gc-panel-content ${t.id === "chat" ? "gc-chat" : ""}`}
              // In the split view the conversation is not behind a tab: it is a region of its own beside the tabs.
              role={split && t.id === "chat" ? "region" : "tabpanel"}
              id={`${ids}-panel-${t.id}`}
              aria-label={split && t.id === "chat" ? "Conversation" : undefined}
              aria-labelledby={split && t.id === "chat" ? undefined : `${ids}-${t.id}`}
              hidden={split ? t.id !== "chat" && t.id !== shownTab : tab !== t.id}
              tabIndex={0}
            >
              {t.id === "chat" ? (
                <div className="gc-away">
                  <WhileAwayCard compact />
                </div>
              ) : null}
              {t.id === "chat" && d ? (
                <CoordinatorThread
                  key={d.area.id}
                  info={d}
                  compact
                  name="Atlas"
                  commandRef={commandRef}
                  draft={draft}
                  onDraft={setDraft}
                  outbox={outbox}
                  onOutboxSent={outboxSent}
                  selection={thread}
                  onSelection={setThread}
                  context={attached}
                  contextRemoved={!full && !!context && !attached}
                  standalone={full}
                  onRemoveContext={() => setRemovedOn(pageKey)}
                  onRestoreContext={() => setRemovedOn(null)}
                  onAskPage={() => {
                    setRemovedOn(null);
                    prefill(ASK_PAGE);
                  }}
                  quickContext={quickContext}
                  scope={scope}
                  onScope={setScope}
                  mentions={mentions}
                  onAnswer={answerDecision}
                  inlineActions={() => <ChatReceipts flow={decisionFlow} />}
                  lastLookedChat={chatSince}
                  sinceCounts={sinceCounts}
                  onJump={(_next, about) => {
                    selectTab("tasks");
                    land(about);
                  }}
                  onRef={onRef}
                />
              ) : null}
              {t.id === "tasks" && shownTab === "tasks" ? (
                <div className="gc-tasks" data-testid="gc-tasks">
                  {/* The decision that was opened: its answer card, with the pager that walks the queue. */}
                  {openRef ? (
                    <NeedsPanel detailOnly key={`d${focusRef!.n}`} initialRef={openRef} onAsk={askDecision} onClosed={() => setFocusRef(null)} />
                  ) : null}
                  {otherAsks.length ? (
                    <section className="gc-list" aria-label="Approvals and proposals">
                      <SectionHeader label="Waiting for your approval" count={otherAsks.length} />
                      {otherAsks.map((ask) => (
                        <Link key={ask.key} href={ask.href}>
                          <strong>{ask.title}</strong>
                          <span>{ask.question} · opens the conversation</span>
                        </Link>
                      ))}
                    </section>
                  ) : null}
                  {interrupted.length ? <ResumeAll count={interrupted.length} refs={interrupted.map((r) => r.ref)} /> : null}
                  <TaskList scope="all" view="flight" onAnswer={(ref) => openAt("tasks", ref)} empty={<p className="gc-hint">Nothing in flight</p>} />
                  <Suggestions scope="all" />
                  {things.changes.length ? (
                    <p className="gc-jump">
                      <Button variant="ghost" size="sm" onClick={() => document.getElementById(`${ids}-changes`)?.scrollIntoView({ block: "start" })}>
                        {things.changes.length === 1 ? "1 change" : `${things.changes.length} changes`} by Atlas in the last 24 hours
                      </Button>
                    </p>
                  ) : null}
                </div>
              ) : null}
              {t.id === "tasks" ? <ChangesSection id={`${ids}-changes`} rows={things.changes} {...cardHooks} /> : null}
            </div>
          ))}
        </>
      )}
    </>
  );
  const statusId = `${ids}-status`;
  return (
    <DecisionFlowContext.Provider value={decisionFlow}>
      <div ref={host} className="gc-host">
        {wide ? (
          <aside
            aria-label="Atlas"
            className={`gc-rail ${expanded ? "" : "gc-strip"}`}
            data-density="sleek"
            style={full ? undefined : ({ width: railWidth } as CSSProperties)}
            data-full={full || undefined}
            data-testid="gc-rail"
            data-open={expanded}
            onKeyDown={onPanelKey}
          >
            {expanded ? (
              <>
                <div
                  hidden={full}
                  className="gc-resizer"
                  role="separator"
                  aria-label="Resize Atlas"
                  aria-orientation="vertical"
                  aria-valuemin={300}
                  aria-valuemax={520}
                  aria-valuenow={width}
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                      e.preventDefault();
                      saveWidth(width + (e.key === "ArrowLeft" ? 20 : -20));
                    }
                  }}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.currentTarget.setPointerCapture(e.pointerId);
                  }}
                  onPointerMove={(e) => {
                    if (e.currentTarget.hasPointerCapture(e.pointerId)) saveWidth(window.innerWidth - e.clientX);
                  }}
                  onPointerUp={(e) => {
                    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
                  }}
                />
                {content}
              </>
            ) : (
              <>
                <Button
                  variant="ghost"
                  className="gc-strip-btn gc-expand"
                  data-density-skip
                  aria-label="Expand Atlas"
                  title={`Atlas · ${tray.text}`}
                  onClick={show}
                >
                  <span className="gc-orb" aria-hidden="true" />
                  <AttentionDot dot={tray.dot} />
                </Button>
                {tabs.slice(1).map((t) => (
                  <Button
                    variant="ghost"
                    className="gc-strip-btn"
                    data-density-skip
                    key={t.id}
                    aria-label={`${t.label}${t.count ? `, ${t.count}` : ""}`}
                    title={t.count ? `${t.label} · ${t.hint}` : t.label}
                    onClick={() => {
                      show();
                      selectTab(t.id);
                    }}
                  >
                    <BoltIcon className="h-4 w-4" />
                    {t.count ? (
                      <span className="gc-badge" data-tone={t.tone}>
                        {t.count}
                      </span>
                    ) : null}
                  </Button>
                ))}
              </>
            )}
          </aside>
        ) : (
          <>
            {!chat && d ? (
              <div className="gc-tray-qa" data-testid="gc-tray-quick-actions">
                <QuickActionChips
                  variant="tray"
                  context={quickContext}
                  onPrompt={(value) => {
                    show();
                    setTab("chat");
                    newDraft(value);
                  }}
                />
              </div>
            ) : null}
            {!chat ? (
              <div className="gc-tray" data-state={tray.state} data-dynamic-tone={line.card?.line.tone}>
                <button
                  type="button"
                  className="gc-tray-main"
                  aria-label="Atlas"
                  aria-describedby={statusId}
                  aria-haspopup="dialog"
                  onClick={showPriority}
                  {...trayMenu.surfaceProps}
                >
                  <span className="gc-tray-avatar">
                    <span className="gc-orb" aria-hidden="true" />
                    <span className="gc-tray-area-dot" aria-hidden="true" style={trayArea ? { background: areaColor(trayArea.id) } : undefined} />
                    <AttentionDot dot={tray.dot} />
                  </span>
                  <span className="gc-tray-copy">
                    <strong>
                      {line.card ? (
                        <>
                          <span aria-hidden="true">{line.card.line.icon} </span>
                          {line.card.line.label}
                        </>
                      ) : (
                        <>
                          Atlas
                          {trayWhere ? <span className="gc-tray-area"> · {trayWhere}</span> : null}
                        </>
                      )}
                    </strong>
                    <span id={statusId} className="gc-tray-status" data-dynamic>
                      <span data-tone={tray.tone === "neutral" ? undefined : tray.tone}>{tray.text}</span>
                      {tray.rest ? <span className="gc-tray-rest"> · {tray.rest}</span> : null}
                    </span>
                  </span>
                  {line.card ? <span className="gc-tray-action">{line.card.action}</span> : null}
                  <ChevronIcon className="gc-tray-chevron h-4 w-4" />
                </button>
              </div>
            ) : null}
            {!chat ? <AnchoredMenu menu={trayMenu} label="Open Atlas at" items={trayActions} /> : null}
            {phoneOpen ? (
              <dialog
                ref={dialog}
                className="gc-sheet"
                data-full={full || undefined}
                data-density="sleek"
                aria-modal="true"
                aria-labelledby={`${ids}-title`}
                onCancel={closePhone}
                onKeyDown={onPanelKey}
                onClick={(e) => {
                  if (e.target === e.currentTarget) {
                    const r = e.currentTarget.getBoundingClientRect();
                    if (e.clientY < r.top) closePhone();
                  }
                }}
              >
                <div {...sheetDrag.zoneProps} className="gc-sheet-grab">
                  <SheetHandle {...sheetDrag.handleProps} label="Close Atlas sheet" />
                </div>
                {content}
                <div data-quick-action-notices className="shrink-0" />
              </dialog>
            ) : null}
          </>
        )}
      </div>
    </DecisionFlowContext.Provider>
  );
}

/** A run a reply mentions, as its row in Chat. Its stop confirmation is its own. */
function MentionedRun(props: {
  run: CoordinatorRunRow;
  runs: readonly CoordinatorRunRow[];
  events: readonly RunEvent[];
  decisions?: readonly Decision[];
  onCompose: (scope: ComposeScope) => void;
  onStop: (run: CoordinatorRunRow) => void | Promise<unknown>;
  onRef: (ref: string) => void;
}) {
  const [stopping, setStopping] = useState<string | null>(null);
  return <RunCard {...props} stopping={stopping} onStopping={setStopping} />;
}
/** What was just answered from Chat (a row's chip, or the composer), with Undo while it lasts. */
function ChatReceipts({ flow }: { flow: DecisionFlow }) {
  const receipts = Object.values(flow.receipts);
  return receipts.length ? (
    <div className="gc-chat-receipts">
      {receipts.map((receipt) => (
        <DecisionReceiptLine key={receipt.view.ref} receipt={receipt} onUndo={receipt.undoable ? () => void flow.undo(receipt.view.ref) : undefined} />
      ))}
    </div>
  ) : null;
}
/** An open decision a reply mentions, as its row in Chat: answer it from its chips, or open it under Needs you. */
function MentionedDecision({
  decision,
  flow,
  now,
  onOpen,
  onAsk,
}: {
  decision: Decision;
  flow: DecisionFlow;
  now: number;
  onOpen: (ref: string) => void;
  onAsk: (ref: string, question: string) => void;
}) {
  return (
    <div data-ref-row={decision.ref} className="gc-mention-decision">
      <DecisionRow view={viewOfDecision(decision)} flow={flow} now={now} onOpen={onOpen} onAsk={onAsk} />
    </div>
  );
}

function AttentionDot({ dot }: { dot: "red" | "yellow" | null }) {
  return dot ? <span className="gc-dot" data-dot={dot} role="img" aria-label={dot === "red" ? "Attention required" : "Updates to review"} /> : null;
}

const actionLabel = changeLabel;
type CardHooks = { data: ItemCardData; onRef: (ref: string) => void; onAsk: (title: string) => void };
/** Changes grouped by the item they were made to, in the order the rows arrive (newest first). */
function byItem(rows: ActivityItem[]) {
  const groups: { key: string; object: ActivityItem["object"]; rows: ActivityItem[] }[] = [];
  for (const row of rows) {
    const key = row.object?.id ?? `row:${row.id}`;
    const group = groups.find((g) => g.key === key);
    if (group) group.rows.push(row);
    else groups.push({ key, object: row.object, rows: [row] });
  }
  return groups;
}
function UndoButton({ row }: { row: ActivityItem }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [pending, setPending] = useState(false);
  const [undone, setUndone] = useState(false);
  const undo = async () => {
    if (!row.undoOpId || pending) return;
    setPending(true);
    try {
      await api.post(`/api/work/ops/${encodeURIComponent(row.undoOpId)}/undo`);
      setUndone(true);
      toast("Undone");
      await Promise.all([qc.invalidateQueries({ queryKey: ["work"] }), qc.invalidateQueries({ queryKey: ["activity"] })]);
    } catch (err) {
      toast(`Not undone: ${(err as Error).message}`, "danger");
    } finally {
      setPending(false);
    }
  };
  return row.undoOpId ? (
    <Button
      variant="ghost"
      size="sm"
      disabled={pending || undone}
      onClick={() => void undo()}
      aria-label={`Undo ${actionLabel(row)}${row.object ? `: ${row.object.title}` : ""}`}
    >
      {undone ? "Undone" : "Undo"}
    </Button>
  ) : null;
}
const CHANGES_SHOWN = 5;
/** What Atlas changed in the last day, grouped by item so three edits to one item read as one entry. */
function ChangesSection({ rows, id, ...hooks }: { rows: ActivityItem[]; id?: string } & CardHooks) {
  const [all, setAll] = useState(false);
  const groups = byItem(rows);
  const shown = all ? groups : groups.slice(0, CHANGES_SHOWN);
  return (
    <section id={id} className="gc-changes" aria-label="Changes">
      <SectionHeader
        label="Changes · last 24 hours"
        action={
          groups.length > CHANGES_SHOWN ? (
            <Button variant="ghost" size="sm" aria-expanded={all} onClick={() => setAll((v) => !v)}>
              {all ? "Show fewer" : `Show all ${groups.length}`}
            </Button>
          ) : undefined
        }
      />
      {!rows.length ? <p className="gc-hint">Nothing changed by Atlas in the last day.</p> : null}
      {rows.length ? (
        <p className="gc-hint gc-changes-count">
          {rows.length === 1 ? "1 change" : `${rows.length} changes`} across {groups.length === 1 ? "1 task" : `${groups.length} tasks`}
          {groups.length > shown.length ? `; showing the ${shown.length} most recent.` : "."}
        </p>
      ) : null}
      <ul className="gc-change-groups">
        {shown.map((group) =>
          group.object ? (
            <li key={group.key}>
              <ItemCard itemId={group.object.id} title={group.object.title} changes={group.rows} undo={(row) => <UndoButton row={row} />} {...hooks} />
            </li>
          ) : (
            <li key={group.key} className="gc-change-group">
              <ul>
                {group.rows.map((row) => (
                  <li key={row.id} className="gc-change-row">
                    <span className="min-w-0 flex-1">
                      {actionLabel(row)}
                      <span className="gc-hint"> · {relativeTime(row.at)}</span>
                    </span>
                    <UndoButton row={row} />
                  </li>
                ))}
              </ul>
            </li>
          ),
        )}
      </ul>
    </section>
  );
}

/**
 * Work a restart interrupted: one confirmed tap sends each a resume prompt in its own chat. Each task also has its
 * own Resume on its row.
 */
function ResumeAll({ count, refs }: { count: number; refs: string[] }) {
  const resumeAll = useResumeAll();
  const [confirm, setConfirm] = useState(false);
  const [note, setNote] = useState("");
  return (
    <section className="gc-list" aria-label="Interrupted work" data-testid="gc-resume-all">
      <p className="gc-resume">
        <span>{count === 1 ? "1 piece of work was interrupted" : `${count} pieces of work were interrupted`}</span>
        <Button size="sm" variant="ghost" disabled={resumeAll.isPending} onClick={() => setConfirm(true)}>
          Resume all {count}
        </Button>
      </p>
      {confirm ? (
        <div role="group" aria-label={`Resume ${count} interrupted?`} className="gc-run-confirm">
          <p>Send a resume prompt to each one&apos;s chat?</p>
          <Button
            size="sm"
            onClick={() => {
              setConfirm(false);
              resumeAll.mutate(refs, {
                onSuccess: ({ results }) => {
                  const sent = results.filter((r) => r.ok).length;
                  const failed = results.length - sent;
                  setNote([sent ? `Resume sent to ${sent}` : "", failed ? `Couldn't resume ${failed}` : ""].filter(Boolean).join(". "));
                },
                onError: (error) => setNote(error instanceof Error ? error.message : "Couldn't resume. Try again."),
              });
            }}
          >
            Confirm
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>
            Cancel
          </Button>
        </div>
      ) : null}
      {note ? (
        <p className="text-sm text-muted" role="status" data-dynamic>
          {note}
        </p>
      ) : null}
    </section>
  );
}
