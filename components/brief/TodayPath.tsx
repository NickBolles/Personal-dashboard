"use client";

import Link from "next/link";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button, ButtonLink, useNow } from "@/components/ui";
import { CheckIcon } from "@/components/icons";
import { formatDueWhen } from "@/components/actions/format";
import { useActionMutation } from "@/components/actions/ActionCard";
import { useAccess } from "@/components/access";
import { useSource } from "@/components/useSource";
import { DecisionNotices, DecisionReceiptLine, DecisionThing } from "@/components/decisions/DecisionBlock";
import { isReceipt, useDecisionFlow, useInboxDecisions, withReceipts } from "@/components/decisions/useAnswerDecision";
import { choreWrite, type SkylightExtra } from "@/components/skylight/model";
import { useSkylightWrite } from "@/components/skylight/useSkylightWrite";
import { useSkylightWriteState } from "@/components/skylight/writeStore";
import { optimisticStatus } from "@/components/skylight/writeState";
import type { BriefFeedbackView, BriefPickView, BriefView as View } from "@/lib/brief";
import type { DecisionView } from "@/lib/decision-view";
import { pathDecisions, pickDone, type PickDone } from "@/lib/home-dash";
import { Feedback } from "./BriefBlocks";
import { allPicks } from "./sky";
import { BRIEF_KEY, type BriefActions } from "./useBrief";

function pickMeta(p: BriefPickView) {
  const a = p.action;
  if (p.state === "done") return ["Done"];
  if (p.state === "gone") return ["No longer open"];
  return [a?.sourceLabel, a ? formatDueWhen(a) : undefined].filter((x): x is string => Boolean(x));
}

/** The open decisions the path leads with: the inbox, for people who can answer them (Atlas work). */
export function usePathDecisions(enabled: boolean) {
  const access = useAccess();
  const q = useInboxDecisions(enabled && access.can("work.use"));
  return pathDecisions(q.data?.entries ?? []);
}

/**
 * The day as one path. On Home it starts with the questions waiting on the person, answered right there (one tap
 * per choice, a receipt with Undo after), then the picks. The first pick still open is the one to be on now: it
 * opens up with its reason, its first step and the page's one primary action. A pick the person does by hand can
 * be marked done from the path; finished picks stay on it, checked.
 */
export function TodayPath({
  view,
  actions,
  fb,
  decisions,
}: {
  view: View;
  actions: BriefActions;
  fb: (key: string) => BriefFeedbackView | undefined;
  /** the questions to lead with (Home), from usePathDecisions */
  decisions?: { items: { key: string; view: DecisionView }[]; more: number };
}) {
  const qc = useQueryClient();
  const { can } = useAccess();
  const now = useNow();
  const { flow, shared } = useDecisionFlow();
  // Receipts belong on the path only for questions it asked (the flow may be the Atlas panel's, shared).
  const [asked, setAsked] = useState<ReadonlySet<string>>(() => new Set());
  const unseen = (decisions?.items ?? []).filter((i) => !asked.has(i.view.ref));
  if (unseen.length) setAsked(new Set([...asked, ...unseen.map((i) => i.view.ref)]));
  const [openRef, setOpenRef] = useState<string | null>(null);
  const complete = useActionMutation();
  const sky = useSource("skylight");
  const skyWrite = useSkylightWrite();
  const skyState = useSkylightWriteState();
  const skylightWritable = (sky.data?.data?.extra as SkylightExtra | undefined)?.writable === true && can("skylight.write");

  // A chore marked done here shows as done at once; the brief catches up on its next read.
  const picks = allPicks(view.brief).map((p) =>
    p.action && p.state === "open" && optimisticStatus(p.action, skyState[p.action.id]) === "completed" ? { ...p, state: "done" as const } : p,
  );
  const current = picks.find((p) => p.state === "open");
  const receipts = Object.fromEntries(Object.entries(flow.receipts).filter(([ref, r]) => r.undoable && asked.has(ref)));
  const asks = withReceipts(decisions?.items.map((i) => i.view) ?? [], receipts);
  if (!picks.length && !asks.length) return null;

  const heading = current || asks.some((a) => !isReceipt(a)) ? "Today" : "Done for today";
  const refresh = () => void qc.invalidateQueries({ queryKey: BRIEF_KEY });
  const markDone = (p: BriefPickView, how: PickDone) => {
    const a = p.action!;
    if (how.kind === "todo") complete.mutate({ actionId: a.id, kind: "complete" }, { onSuccess: refresh });
    else if (how.kind === "skylight") {
      const op = choreWrite(a, "chore.complete");
      if (op) skyWrite.request(op, a.id);
    } else void actions.settle(how.itemId, p.title);
  };
  const doneFor = (p: BriefPickView) => (p.state === "open" ? pickDone(p.action, { skylightWritable, work: can("work.use") }) : null);

  return (
    <section aria-labelledby="brief-path-h">
      <h2 className="brief-h" id="brief-path-h">
        {heading}
      </h2>
      <ol className="brief-path">
        {asks.map((row, i) =>
          isReceipt(row) ? (
            <li key={`d:${row.view.ref}`} data-kind="ask" data-state="done">
              <span className="brief-node" aria-hidden="true">
                <CheckIcon className="h-4 w-4" />
              </span>
              <div className="brief-pick">
                <DecisionReceiptLine receipt={row} onUndo={() => void flow.undo(row.view.ref)} />
              </div>
            </li>
          ) : (
            <li key={`d:${row.ref}`} data-kind="ask" data-state="open">
              <span className="brief-node" aria-hidden="true">
                {i + 1}
              </span>
              <div className="brief-pick">
                <span className="brief-kicker">Needs your answer</span>
                <DecisionThing view={row} flow={flow} now={now} index={i} open={openRef === row.ref} onToggle={(ref, open) => setOpenRef(open ? ref : null)} />
              </div>
            </li>
          ),
        )}
        {picks.map((p, j) => {
          const i = asks.length + j;
          const key = `pick:${p.actionId}`;
          const a = p.action;
          const isCurrent = p === current;
          const how = doneFor(p);
          const feedback = <Feedback briefId={view.brief.id} targetKey={key} about={p.title} current={fb(key)} send={actions.sendFeedback} />;
          const doneButton = how ? (
            <Button
              variant={isCurrent ? "primary" : "ghost"}
              size="sm"
              icon={<CheckIcon className="h-4 w-4" />}
              loading={how.kind === "todo" && complete.isPending && complete.variables?.actionId === a?.id}
              aria-label={`Mark done: ${p.title}`}
              onClick={() => markDone(p, how)}
            >
              Mark done
            </Button>
          ) : null;
          return (
            <li key={p.actionId} data-state={p.state} data-current={isCurrent || undefined}>
              <span className="brief-node" aria-hidden="true">
                {p.state === "done" ? <CheckIcon className="h-4 w-4" /> : i + 1}
              </span>
              <div className="brief-pick">
                {isCurrent ? <h3 className="brief-pick-title">{a ? <Link href={a.href}>{p.title}</Link> : p.title}</h3> : null}
                {!isCurrent && a ? (
                  <Link href={a.href} className="brief-pick-title">
                    {p.title}
                  </Link>
                ) : null}
                {!isCurrent && !a ? <span className="brief-pick-title">{p.title}</span> : null}
                {p.why && p.state !== "done" ? <p className="brief-why">{p.why}</p> : null}
                {isCurrent && p.step ? (
                  <p className="brief-step">
                    <b>First step</b> {p.step}
                  </p>
                ) : null}
                <p className="brief-meta" data-dynamic>
                  {pickMeta(p).map((m) => (
                    <span key={m}>{m}</span>
                  ))}
                </p>
                {isCurrent ? (
                  <div className="brief-row-actions">
                    {doneButton}
                    {a ? (
                      <ButtonLink href={a.href} variant={how ? "ghost" : "primary"} size="sm" external={a.external}>
                        {a.primaryAction?.kind === "open" ? a.primaryAction.label : "Open"}
                      </ButtonLink>
                    ) : null}
                    {feedback}
                  </div>
                ) : doneButton ? (
                  <div className="brief-row-actions brief-row-actions-quiet">{doneButton}</div>
                ) : null}
              </div>
              {isCurrent ? null : feedback}
            </li>
          );
        })}
      </ol>
      {decisions?.more ? (
        <Link href="/decisions" className="brief-path-more">
          {decisions.more === 1 ? "1 more needs you" : `${decisions.more} more need you`}
        </Link>
      ) : null}
      {shared ? null : <DecisionNotices notices={flow.notices} />}
      {skyWrite.node}
    </section>
  );
}

/** The Next up card's Decisions row leaves out what the path already asks. */
export function withoutPathDecisions(deck: View["deck"], keys: ReadonlySet<string>): View["deck"] {
  if (!keys.size) return deck;
  return deck.flatMap((card) => {
    if (card.kind !== "decisions") return [card];
    const rows = card.rows.filter((r) => !keys.has(r.id));
    const extra = card.extra?.filter((r) => !keys.has(r.id));
    const total = card.total - (card.rows.length - rows.length) - ((card.extra?.length ?? 0) - (extra?.length ?? 0));
    return rows.length ? [{ ...card, rows, total, ...(extra ? { extra } : {}) }] : [];
  });
}
