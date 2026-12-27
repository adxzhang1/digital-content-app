"use client";

import { useQuery } from "@tanstack/react-query";
import { isAuthSessionLoading, useAuth } from "@/features/auth/auth-provider";
import { fetchShelf } from "./orbit-api";

export function useOrbits(enabled = true) {
  const { account, session } = useAuth();
  const waiting = isAuthSessionLoading(session);
  const key = ["orbits", account?.userId ?? null];
  const shelf = useQuery({
    queryKey: key,
    enabled: enabled && !waiting,
    queryFn: ({ signal }) => fetchShelf(!!account, signal),
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });
  return {
    key, shelf, account,
    waiting: enabled && (waiting || shelf.isPending),
  };
}
