"use client";

import { useEffect, useRef, useState } from "react";
import { RowTitle } from "./InlineEdit";
import { filterItems, ItemChips, ItemFilterBar, NO_FILTER, type ItemFilter } from "./ItemMeta";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/client/api";
import { Button, ButtonLink, ErrorNote, KSpinner, cx } from "@/components/ui";
import { useSmartSettings } from "@/components/smart/AssistantText";
import { InlineBrief } from "@/components/smart/InlineBrief";
import { StatusBadge, StatusDot, useWorkMutation } from "@/components/work/common";
import { STATUS_LABELS, type InboxResponse, type TodayCard, type TodayResponse } from "@/lib/work";

export function useToday(filter: ItemFilter = NO_FILTER) {
  const qs = new URLSearchParams();
  if (filter.tag) qs.set("tag", filter.tag);
  if (filter.assignee) qs.set("assignee", filter.assignee);
  const s = qs.toString();
  return useQuery({
    queryKey: ["work", "today", s],
    queryFn: () => api.get<TodayResponse>(`/api/work/today${s ? `?${s}` : ""}`),
    placeholderData: keepPreviousData,
  });
}
export function useInbox() {
  return useQuery({ queryKey: ["work", "inbox"], queryFn: () => api.get<InboxResponse>("/api/work/inbox"), staleTime: 15_000 });
}

type Kpi = { key: string; label: string; value: number | null; tone?: "warn" | "danger" | "ok" | "accent"; onClick?: () => void };

/** Short date for list meta: the year only when it isn't this year (design review D16). */
function fmtShort(d: string) {
  const [y, m, day] = d.slice(0, 10).split("-").map(Number);
  const sameYear = y === new Date().getFullYear();
  return new Date(Date.UTC(y!, m! - 1, day!)).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
    timeZone: "UTC",
  });
}

/**
 * The Command Center KPI strip (Direction C): one hairline bar of dense numbers,
 * each a way in. Always one row; phones scroll it sideways.
 */
export function KpiStrip({ kpis }: { kpis: Kpi[] }) {
  return (
    <ul aria-label="Work at a glance" className="scroll-x-clean grid auto-cols-[minmax(144px,1fr)] grid-flow-col gap-px rounded-lg border border-line bg-line">
      {kpis.map((k) => {
        const body = (
          <>
            <span
              className={cx(
                "block text-xl leading-6 font-semibold tracking-tight tabular-nums",
                !!k.value && k.tone === "warn" && "text-warn",
                !!k.value && k.tone === "danger" && "text-danger",
                !!k.value && k.tone === "ok" && "text-ok",
                !!k.value && k.tone === "accent" && "text-accent",
              )}
            >
              {k.value ?? "—"}
            </span>
            <span className="block truncate text-xs leading-4 text-muted">{k.label}</span>
          </>
        );
        return (
          <li key={k.key} data-kpi={k.key} className="min-w-0 bg-surface">
            {k.onClick ? (
              <button
                type="button"
                onClick={k.onClick}
                className="tap block w-full px-3 py-1.5 text-left hover:bg-surface-2"
                aria-label={`${k.label}: ${k.value ?? "unknown"}`}
              >
                {body}
              </button>
            ) : (
              <div className="px-3 py-1.5">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function CardList({
  title,
  id,
  cards,
  empty,
  action,
  onOpen,
  urgent,
}: {
  title: string;
  id: string;
  cards: TodayCard[];
  empty: string;
  action: { label: string; do?: string };
  onOpen: (id: string, action?: string) => void;
  /** a warn accent on the rows (proof due) */
  urgent?: boolean;
}) {
  // Empty: one quiet line instead of a full panel (design review D9).
  if (!cards.length)
    return (
      <section
        aria-labelledby={id}
        className="flex min-w-0 flex-wrap items-baseline gap-2 self-start rounded-lg border border-dashed border-line px-3 py-2"
        data-empty
      >
        <h3 id={id} className="wk-label shrink-0">
          {title}
        </h3>
        <p className="min-w-0 truncate text-xs text-muted">{empty}</p>
      </section>
    );
  return (
    <section aria-labelledby={id} className="wk-card min-w-0 overflow-hidden">
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-1.5">
        <h3 id={id} className="wk-label">
          {title}
        </h3>
        <span className="text-xs text-muted tabular-nums">{cards.length}</span>
      </div>
      {cards.length ? (
        <ul className="wk-rows">
          {cards.map((c) => (
            <li key={c.id} className={cx("wk-row-hover flex min-w-0 flex-wrap items-center gap-x-2.5 px-3 py-1.5", urgent && "border-l-4 border-l-warn pl-2")}>
              <StatusDot status={c.status} />
              <div className="min-w-0 flex-1">
                <RowTitle
                  id={c.id}
                  title={c.title}
                  className="tap min-w-0 text-left text-sm leading-snug font-semibold break-words hover:underline"
                  onOpen={() => onOpen(c.id)}
                />
                <p className="line-clamp-2 text-xs break-words text-muted">
                  {[c.path, c.detail, c.due ? `due ${fmtShort(c.due)}` : null, c.nextAction ? `Next: ${c.nextAction}` : null].filter(Boolean).join(" · ")}
                </p>
                <ItemChips tags={c.tags} assignee={c.assignee} />
              </div>
              {/* Phones: the dot carries the status; the pill joins it from 640px. The action stays on the right. */}
              <span className="flex min-w-0 max-w-full flex-wrap items-center gap-2 self-center">
                <span className="hidden sm:inline-flex">
                  <StatusBadge status={c.status} />
                </span>
                <span className="sr-only sm:hidden">{STATUS_LABELS[c.status]}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  className="max-w-full whitespace-normal"
                  onClick={() => onOpen(c.id, action.do)}
                  aria-label={`${action.label}: ${c.title}`}
                >
                  {action.label}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-3 py-2.5 text-sm text-muted">{empty}</p>
      )}
    </section>
  );
}

/** Today: the /work front door. Continue first, then what needs proof, settling or attention. */
/**
 * Deep links like /areas/today#today-proof land before the Today data loads, so the
 * browser's own anchor jump finds nothing. Once the data is ready (the target
 * has mounted), scroll the hashed section into view — once per hash.
 */
function useHashScroll(ready: boolean) {
  const done = useRef<string | null>(null);
  useEffect(() => {
    if (!ready) return;
    const hash = decodeURIComponent(window.location.hash.slice(1));
    if (!hash || !hash.startsWith("today-") || done.current === hash) return;
    const raf = requestAnimationFrame(() => {
      const el = document.getElementById(hash);
      if (!el) return;
      done.current = hash;
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      el.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
    });
    return () => cancelAnimationFrame(raf);
  }, [ready]);
}

export function TodayView({ onOpen, onInbox }: { onOpen: (id: string, action?: string) => void; onInbox: () => void }) {
  const [filter, setFilter] = useState<ItemFilter>(NO_FILTER);
  const q = useToday(filter);
  const inbox = useInbox();
  const smart = useSmartSettings();
  useHashScroll(q.isSuccess);
  if (q.isPending)
    return (
      <span role="status" className="inline-flex items-center gap-2">
        <KSpinner />
        Loading today…
      </span>
    );
  if (q.error) return <ErrorNote error={q.error} retry={() => q.refetch()} />;
  const raw = q.data;
  const f = (cards: TodayCard[]) => filterItems(cards, filter);
  const t = {
    ...raw,
    continue: f(raw.continue),
    proofDue: f(raw.proofDue),
    readyToSettle: f(raw.readyToSettle),
    overdue: f(raw.overdue),
    settleSuggestions: raw.settleSuggestions ? f(raw.settleSuggestions) : raw.settleSuggestions,
  };
  // the server filters before its section limits (#155); f() above only covers a stale placeholder
  const allCards = raw.facets ?? [...raw.continue, ...raw.proofDue, ...raw.readyToSettle, ...raw.overdue, ...(raw.settleSuggestions ?? [])];
  const inboxCount = inbox.data?.count ?? null;
  const first = t.continue[0];
  const [y, m, d] = t.today.split("-").map(Number);
  const dateLabel = new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  return (
    <section aria-labelledby="today-title" className="@container space-y-2.5" data-testid="work-today">
      <div>
        <p className="wk-eyebrow">{dateLabel}</p>
        <h2 id="today-title" className="text-xl leading-tight font-semibold tracking-tight">
          Today
        </h2>
        <p className="mt-0.5 text-sm text-muted">
          {t.proofDue.length ? `${t.proofDue.length === 1 ? "One thing needs" : `${t.proofDue.length} things need`} proof` : "Nothing is waiting on proof"}
          {first ? `, and “${first.title}” is ready to continue.` : "."}
        </p>
      </div>
      {smart.data?.enabled ? (
        <>
          <InlineBrief />
          <nav aria-label="Workflows" className="flex flex-wrap gap-1.5" data-testid="today-workflows">
            <ButtonLink size="sm" href="/areas/plan" className="max-w-full whitespace-normal">
              Plan the week
            </ButtonLink>
          </nav>
        </>
      ) : null}
      <ItemFilterBar rows={allCards} value={filter} onChange={setFilter} idPrefix="today" />
      <KpiStrip
        kpis={[
          { key: "in_progress", label: "In progress", value: t.kpis.inProgress, tone: "accent" },
          { key: "awaiting_validation", label: "Awaiting validation", value: t.kpis.awaitingValidation, tone: "warn" },
          { key: "overdue", label: "Overdue", value: t.kpis.overdue, tone: "danger" },
          { key: "inbox", label: "In the inbox", value: inboxCount, tone: "accent", onClick: onInbox },
          { key: "merged", label: "Merged, not settled", value: t.kpis.mergedNotSettled, tone: "ok" },
          // Shown only when something is waiting, so the strip is unchanged for people without AI reports.
          ...(t.kpis.reportsReady ? [{ key: "reports", label: "Reports ready", value: t.kpis.reportsReady, tone: "accent" as const }] : []),
        ]}
      />
      {t.readyForYou?.length ? (
        <section aria-labelledby="today-ready" className="card" data-testid="today-ready">
          <h3 id="today-ready" className="font-semibold">
            Ready for you
          </h3>
          <ul className="wk-rows">
            {t.readyForYou.map((r) => (
              <li key={r.reportId}>
                <a
                  className="tap flex min-w-0 flex-col py-2 hover:bg-surface-2"
                  href={
                    r.itemId
                      ? `/areas?item=${encodeURIComponent(r.itemId)}&report=${encodeURIComponent(r.reportId)}`
                      : `/inbox?entry=${encodeURIComponent(r.inboxId ?? "")}`
                  }
                >
                  <span className="truncate text-sm font-medium">✦ {r.title}</span>
                  {r.summary ? <span className="line-clamp-1 text-sm text-muted">{r.summary}</span> : null}
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <CardList
        id="today-continue"
        title="Continue"
        cards={t.continue}
        empty="Nothing in progress. Pick something from the tree and start focused work."
        action={{ label: "Continue" }}
        onOpen={onOpen}
      />
      <div className="grid grid-cols-1 gap-2.5 @min-[1000px]:grid-cols-2">
        <CardList
          id="today-proof"
          title="Proof due"
          cards={t.proofDue}
          empty="No work is waiting for validation."
          action={{ label: "Record result", do: "validate" }}
          onOpen={onOpen}
          urgent
        />
        <CardList
          id="today-settle"
          title="PR merged — settle?"
          cards={t.readyToSettle}
          empty="Nothing waiting to be settled."
          action={{ label: "Settle…", do: "settle" }}
          onOpen={onOpen}
        />
        {t.overdue.length ? <CardList id="today-overdue" title="Overdue" cards={t.overdue} empty="" action={{ label: "Open" }} onOpen={onOpen} /> : null}
        {t.settleSuggestions?.length ? (
          <CardList
            id="today-suggest"
            title="Ready to settle?"
            cards={t.settleSuggestions}
            empty=""
            action={{ label: "Settle…", do: "settle" }}
            onOpen={onOpen}
          />
        ) : null}
      </div>
      {t.autoSettled?.length ? <AutoSettled cards={t.autoSettled} onOpen={onOpen} /> : null}
      {inboxCount ? (
        <p className="text-sm">
          <Button type="button" variant="ghost" className="max-w-full whitespace-normal text-accent underline" onClick={onInbox}>
            {inboxCount} waiting in the inbox
          </Button>
        </p>
      ) : null}
    </section>
  );
}

/** Settled by an area's "settle automatically after a quiet period" policy, or by an agent finishing its own work (D-66): undoable for a week. */
function AutoSettled({ cards, onOpen }: { cards: TodayResponse["autoSettled"]; onOpen: (id: string) => void }) {
  const undo = useWorkMutation((opId: string) => api.post(`/api/work/ops/${encodeURIComponent(opId)}/undo`, {}), { ok: "Reopened" });
  return (
    <section aria-labelledby="today-auto" className="wk-card min-w-0 overflow-hidden">
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
        <h3 id="today-auto" className="wk-label">
          Settled automatically
        </h3>
        <span className="text-xs text-muted tabular-nums">{cards.length}</span>
      </div>
      <ul className="wk-rows">
        {cards.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
            <div className="min-w-0 flex-1 basis-48">
              <Button
                type="button"
                variant="ghost"
                className="min-w-0 max-w-full whitespace-normal text-left text-sm font-semibold break-words hover:underline"
                onClick={() => onOpen(c.id)}
              >
                {c.title}
              </Button>
              <p className="text-xs break-words text-muted">{[c.path, c.detail].filter(Boolean).join(" · ")}</p>
            </div>
            {c.opId ? (
              <Button
                size="sm"
                onClick={() => undo.mutate(c.opId!)}
                loading={undo.isPending && undo.variables === c.opId}
                aria-label={`Undo settle: ${c.title}`}
              >
                Undo
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
