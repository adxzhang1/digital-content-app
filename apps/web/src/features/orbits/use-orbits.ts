"use client";

import { useQuery } from "@tanstack/react-query";
import { isAuthSessionLoading, useAuth } from "@/features/auth/auth-provider";
import { fetchShelf } from "./orbit-api";

export function useOrbits(enabled = true) {
  const { account, session } = useAuth();
  const uid = session.status === "ready" ? session.firebaseUser.uid : null;
  const waiting = isAuthSessionLoading(session);
  const key = ["orbits", account?.userId ?? null];
  const shelf = useQuery({
    queryKey: key,
    enabled: enabled && !waiting,
    networkMode: uid === null ? "always" : "online",
    queryFn: ({ signal }) => fetchShelf(uid, signal),
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });
  return {
    key, shelf, account, uid,
    waiting: enabled && (waiting || shelf.isPending),
  };
}
