"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/client/api";
import type { BalancePeriod, BalanceView, CommitmentCheck, CommitmentCreate, CommitmentList, CommitmentPatch, ValuesPut, ValuesView } from "@/lib/values";

/** Under the brief's key with the insights, so a tick refreshes the sky (its aurora) too. */
export const VALUES_KEY = ["brief", "values"] as const;
export const balanceKey = (p: BalancePeriod) => ["brief", "balance", p] as const;
export const COMMITMENTS_KEY = ["brief", "commitments"] as const;

export function useValues() {
  return useQuery({ queryKey: VALUES_KEY, queryFn: () => api.get<ValuesView>("/api/values") });
}

export function useBalance(period: BalancePeriod) {
  return useQuery({ queryKey: balanceKey(period), queryFn: () => api.get<BalanceView>(`/api/balance?period=${period}`), staleTime: 60_000 });
}

export function useCommitments() {
  return useQuery({ queryKey: COMMITMENTS_KEY, queryFn: () => api.get<CommitmentList>("/api/commitments"), staleTime: 30_000 });
}

/** Save values, and add, change, archive or tick commitments; each answers with the new list, and the sky and balance refresh. */
export function useValueActions() {
  const qc = useQueryClient();
  const after =
    <T>(key: readonly unknown[]) =>
    (r: T) => {
      qc.setQueryData(key, r);
      void qc.invalidateQueries({ queryKey: ["brief"], predicate: (q) => q.queryKey[1] !== key[1] });
      return r;
    };
  return {
    saveValues: (body: ValuesPut) => api.put<ValuesView>("/api/values", body).then(after<ValuesView>(VALUES_KEY)),
    addCommitment: (body: CommitmentCreate) => api.post<CommitmentList>("/api/commitments", body).then(after<CommitmentList>(COMMITMENTS_KEY)),
    changeCommitment: (id: string, body: CommitmentPatch) =>
      api.patch<CommitmentList>(`/api/commitments/${encodeURIComponent(id)}`, body).then(after<CommitmentList>(COMMITMENTS_KEY)),
    check: (id: string, body: CommitmentCheck) =>
      api.post<CommitmentList>(`/api/commitments/${encodeURIComponent(id)}/check`, body).then(after<CommitmentList>(COMMITMENTS_KEY)),
  };
}
