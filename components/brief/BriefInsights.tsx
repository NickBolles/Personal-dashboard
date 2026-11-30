"use client";

import Link from "next/link";
import { Button } from "@/components/ui";
import { BRIEF_KIND_LABEL, BRIEF_NOTE_KIND_LABEL, type BriefBlockView, type BriefFeedbackView, type BriefNoteView, type BriefView } from "@/lib/brief";
import { INSIGHT_KIND_LABEL, type InsightView } from "@/lib/insights";
import { useInsights, type InsightActions } from "@/components/insights/useInsights";
import { BriefBlock } from "./BriefBlocks";
import { Carousel, type Slide } from "./Carousel";
import type { BriefActions } from "./useBrief";

/** Cards about the person, in the order they read best: what was noticed, then an idea, then the honest take. */
export const ABOUT_YOU: BriefBlockView["kind"][] = ["insight", "idea", "callout"];

const BLOCK_KIND = { noticed: "insight", idea: "idea", take: "callout", week: "insight" } as const;

/** An insight as the brief's card: today's block when it is on today's brief (ticks and all), else rebuilt from the row. */
export function insightBlock(i: InsightView, view: BriefView | undefined): BriefBlockView {
  const today = view && i.briefId === view.brief.id ? view.brief.blocks.find((b) => b.id === i.blockId) : undefined;
  if (today) return today;
  return {
    id: i.blockId ?? i.id,
    kind: BLOCK_KIND[i.kind],
    title: i.title,
    ...(i.body ? { text: i.body } : {}),
    ...(i.steps.length ? { steps: i.steps } : {}),
    ...(i.ask ? { ask: i.ask } : {}),
  };
}

/** Archive and Later under a card. */
export function InsightButtons({ insight, actions }: { insight: InsightView; actions: InsightActions }) {
  return (
    <div className="insight-acts">
      <Button size="sm" variant="ghost" onClick={() => void actions.decide(insight, "archive")}>
        Archive<span className="sr-only">: {insight.title}</span>
      </Button>
      <Button size="sm" variant="ghost" onClick={() => void actions.decide(insight, "later")}>
        Later<span className="sr-only">: {insight.title}</span>
      </Button>
    </div>
  );
}

/** Something lasting Jarvis proposes to remember. Dashed teal: nothing uses it until it is kept. */
function Proposal({ note, actions }: { note: BriefNoteView; actions: BriefActions }) {
  return (
    <article className="brief-card brief-propose" data-family="you">
      <p className="brief-kind">
        <span>{BRIEF_NOTE_KIND_LABEL[note.kind]}</span>
        <span className="brief-kind-sub">to remember</span>
      </p>
      <h3 className="brief-card-title">{note.text}</h3>
      {note.evidence ? <p className="brief-because">{note.evidence}</p> : null}
      <div className="brief-propose-actions">
        <Button size="sm" variant="agent" onClick={() => void actions.patchNote(note, "active")}>
          Keep<span className="sr-only">: {note.text}</span>
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void actions.patchNote(note, "dismissed")}>
          Not true<span className="sr-only">: {note.text}</span>
        </Button>
      </div>
    </article>
  );
}

/**
 * Insights: one carousel of what the brief has to say about the person, read from the insights store
 * (docs/insights.md) so archiving here, on Insights or on another device takes the card away everywhere.
 * What was noticed, an idea, an honest take (their small steps folded), each with Archive and Later, then
 * anything it proposes to remember. Cards keep their own height; the row fits the ones showing.
 */
export function BriefInsights({
  view,
  actions,
  insightActions,
  fb,
}: {
  view: BriefView;
  actions: BriefActions;
  insightActions: InsightActions;
  fb: (key: string) => BriefFeedbackView | undefined;
}) {
  const q = useInsights();
  const waiting = q.data?.insights ?? [];
  // Until the store answers, today's cards as the brief has them (no buttons yet).
  const loading: Slide[] = q.data
    ? []
    : view.brief.blocks
        .filter((b) => ABOUT_YOU.includes(b.kind))
        .sort((a, b) => ABOUT_YOU.indexOf(a.kind) - ABOUT_YOU.indexOf(b.kind))
        .map((b) => ({
          key: b.id,
          label: BRIEF_KIND_LABEL[b.kind],
          node: <BriefBlock block={b} briefId={view.brief.id} feedback={fb(`block:${b.id}`)} send={actions.sendFeedback} tick={actions.tick} fold />,
        }));
  const slides: Slide[] = [
    ...loading,
    ...waiting.map((i) => {
      const block = insightBlock(i, view);
      return {
        key: i.id,
        label: INSIGHT_KIND_LABEL[i.kind],
        node: (
          <BriefBlock
            block={block}
            briefId={i.briefId}
            feedback={i.briefId === view.brief.id ? fb(`block:${block.id}`) : undefined}
            send={actions.sendFeedback}
            tick={actions.tick}
            fold
            footer={<InsightButtons insight={i} actions={insightActions} />}
          />
        ),
      };
    }),
    ...view.proposals.map((n) => ({
      key: n.id,
      label: `Jarvis noticed: ${BRIEF_NOTE_KIND_LABEL[n.kind]}`,
      node: <Proposal note={n} actions={actions} />,
    })),
  ];
  return (
    <>
      <Carousel id="brief-insights-h" title="Insights" slides={slides} cycle={view.settings.cycle} fit testId="brief-insights" />
      {q.data ? (
        <p className="insight-see-all">
          <Link href="/insights">{waiting.length ? "See all, with your week" : "All caught up. See your week"}</Link>
        </p>
      ) : null}
    </>
  );
}
