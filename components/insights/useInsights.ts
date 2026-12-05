"use client";

import { useCallback, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/client/api";
import type { InsightAction, InsightActionResult, InsightList, InsightView, InsightWeek } from "@/lib/insights";
import type { InsightAhead } from "@/lib/insights-ahead";

/** Under the brief's key: a brief action (a rebuild, a tick) refreshes the insights and the sky with it. */
export const INSIGHTS_KEY = ["brief", "insights"] as const;
export const INSIGHT_WEEK_KEY = ["brief", "insights", "week"] as const;
export const INSIGHT_AHEAD_KEY = ["brief", "insights", "ahead"] as const;

/** Insights waiting. Polls, so archiving on one device takes the card (and its glow) away on the others. */
export function useInsights(enabled = true) {
  return useQuery({
    queryKey: INSIGHTS_KEY,
    queryFn: () => api.get<InsightList>("/api/insights"),
    enabled,
    staleTime: 20_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
}

export function useInsightWeek() {
  return useQuery({ queryKey: INSIGHT_WEEK_KEY, queryFn: () => api.get<InsightWeek>("/api/insights/week"), staleTime: 60_000 });
}

/** Focus this week and what is up next. */
export function useInsightAhead() {
  return useQuery({ queryKey: INSIGHT_AHEAD_KEY, queryFn: () => api.get<InsightAhead>("/api/insights/ahead"), staleTime: 60_000 });
}

const MESSAGE: Record<Exclude<InsightAction, "reopen">, (r: InsightActionResult) => string> = {
  archive: () => "Archived. It won’t come up again",
  later: () => "Later. It comes back in tomorrow’s brief",
  act: (r) => (r.created.length === 1 ? "Added to Ready" : `Added ${r.created.length} to Ready`),
};

export type InsightUndo = { message: string; id: string } | null;

/**
 * Archive, Later and Act: the card leaves the list at once and comes back if the save fails. Each offers
 * Undo (Reopen) for a few seconds; the sky and the week refresh after.
 */
export function useInsightActions() {
  const qc = useQueryClient();
  const [undo, setUndo] = useState<InsightUndo>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => void qc.invalidateQueries({ queryKey: ["brief"] }), [qc]);

  const decide = useCallback(
    async (insight: InsightView, action: Exclude<InsightAction, "reopen">, steps?: number[]) => {
      const before = qc.getQueryData<InsightList>(INSIGHTS_KEY);
      qc.setQueryData<InsightList>(INSIGHTS_KEY, (v) => (v ? { ...v, insights: v.insights.filter((i) => i.id !== insight.id) } : v));
      setError(null);
      try {
        const r = await api.post<InsightActionResult>(`/api/insights/${encodeURIComponent(insight.id)}`, { action, ...(steps ? { steps } : {}) });
        setUndo({ message: MESSAGE[action](r), id: insight.id });
        refresh();
        return r;
      } catch (e) {
        if (before) qc.setQueryData(INSIGHTS_KEY, before);
        setError(e instanceof Error ? e.message : "That didn't save. Try again.");
        return null;
      }
    },
    [qc, refresh],
  );

  const reopen = useCallback(
    async (id: string) => {
      setUndo(null);
      try {
        await api.post(`/api/insights/${encodeURIComponent(id)}`, { action: "reopen" });
      } catch (e) {
        setError(e instanceof Error ? e.message : "Undo didn't work. Try again.");
      }
      refresh();
    },
    [refresh],
  );

  return { decide, reopen, undo, setUndo, error, setError };
}

export type InsightActions = ReturnType<typeof useInsightActions>;
