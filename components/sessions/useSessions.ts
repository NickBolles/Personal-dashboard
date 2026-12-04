"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/client/api";
import type { Session } from "@/lib/sessions";

export const SESSIONS_KEY = ["sessions"] as const;

/** Every session on every runtime. `live`: on screen, so keep it current; otherwise a slow tick feeds the badge. */
export function useSessions(live = false, enabled = true) {
  return useQuery({
    queryKey: SESSIONS_KEY,
    queryFn: ({ signal }) => api.get<{ sessions: Session[] }>("/api/sessions", signal),
    enabled,
    refetchInterval: live ? 10_000 : 30_000,
  });
}

export function useSession(id: string) {
  return useQuery({
    queryKey: [...SESSIONS_KEY, id],
    queryFn: ({ signal }) => api.get<{ session: Session }>(`/api/sessions/${encodeURIComponent(id)}`, signal),
    refetchInterval: 10_000,
    retry: (count, error) => (error as { status?: number }).status !== 404 && count < 2,
  });
}
