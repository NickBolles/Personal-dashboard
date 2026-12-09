"use client";

import { useState } from "react";
import { RunCard } from "@/components/coordinator/running/RunCard";
import { useCoordinatorRuns } from "@/components/coordinator/running/useCoordinatorRuns";
import { useCoordinatorDecisions } from "@/components/decisions/useAnswerDecision";
import { COORDINATOR_COMPOSE_EVENT, COORDINATOR_STOP_EVENT } from "@/components/navigation/commands";
import type { ComposeScope } from "@/lib/coordinator/compose";
import type { CoordinatorRunRow } from "@/lib/coordinator/runs-view";
import type { Session } from "@/lib/sessions";
import "./sessions.css";

const compose = (scope: ComposeScope) => void window.dispatchEvent(new CustomEvent(COORDINATOR_COMPOSE_EVENT, { detail: scope }));
const stop = (run: CoordinatorRunRow) => void window.dispatchEvent(new CustomEvent(COORDINATOR_STOP_EVENT, { detail: run }));

/**
 * What a coordinator run (R-n) is doing: its own card, with what it needs, its pipeline, steps, sub-runs and events,
 * and the actions runs already take (Steer or Reply, Retry or Resume, Ask and Stop go through Atlas's one composer
 * and stop command). Used by the session view and by a task's chat for a run that has no chat of the task's own.
 */
export function SessionRunCard({ session: s, defaultOpen = true }: { session: Pick<Session, "ref" | "source">; defaultOpen?: boolean }) {
  const runs = useCoordinatorRuns(true, s.source === "run");
  const decisions = useCoordinatorDecisions();
  const [stopping, setStopping] = useState<string | null>(null);
  const run = s.ref ? runs.data?.runs.find((r) => r.ref === s.ref) : undefined;
  if (run)
    return (
      <RunCard
        run={run}
        runs={runs.data?.runs ?? []}
        events={runs.data?.events ?? []}
        decisions={decisions.data?.decisions}
        onCompose={compose}
        onStop={stop}
        stopping={stopping}
        onStopping={setStopping}
        defaultOpen={defaultOpen}
      />
    );
  return <p className="ses-note">{runs.isLoading ? "Loading its steps…" : "Its steps aren't available right now."}</p>;
}
