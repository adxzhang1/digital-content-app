"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useAuth } from "@/features/auth/auth-provider";
import type { MembershipsResponse } from "@/features/billing/billing";
import { fetchMemberships } from "@/features/billing/billing-api";

type Readiness = MembershipsResponse["creatorStatus"] | "error";

// The first page refreshes expiring creator eligibility. Never walk a
// creator's personal subscription history just to check publishing access.
async function check(uid: string | undefined, signal: AbortSignal): Promise<Readiness> {
  if (!uid || !navigator.onLine) return "error";
  try {
    const data = await fetchMemberships({
      uid, signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    });
    if (data.enabled === false) return "disabled";
    // A pause on new subscriptions still permits posts for existing members.
    return data.enabled === true && data.creatorStatus ? data.creatorStatus : "error";
  } catch {
    signal.throwIfAborted();
    return "error";
  }
}

export function useMembershipReadiness() {
  const { account, firebaseUser } = useAuth();
  const uid = firebaseUser?.uid;
  const client = useQueryClient();
  const queryKey = ["billing", "publishing", account?.userId, uid];
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => check(uid, signal),
    staleTime: 30_000,
    networkMode: "always",
    refetchOnReconnect: false,
    retry: false,
  });
  const status: Readiness | "loading" = query.isFetching ? "loading" : query.data ?? "error";

  async function verify(signal: AbortSignal) {
    // An editor can remain open longer than the server's readiness window.
    // A fresh read on Publish must finish before requesting upload quota.
    const current = await check(uid, signal);
    signal.throwIfAborted();
    client.setQueryData(queryKey, current);
    if (current !== status) {
      void client.invalidateQueries({ queryKey: ["memberships", account?.userId] });
    }
    return current === "ready";
  }

  return { status, verify, retry: () => void query.refetch() };
}

const messages = {
  loading: "Checking paid memberships…",
  disabled: "Paid memberships aren’t available right now.",
  unlinked: "To publish for members, connect Stripe payouts in Studio’s Memberships tab.",
  pending: "Payout setup is pending. Check the Memberships tab for next steps.",
  unavailable: "Stripe payout status is temporarily unavailable.",
  error: "Couldn’t verify paid memberships. Check your connection and try again.",
};

export function MembershipHint({ readiness, selected }: {
  readiness: ReturnType<typeof useMembershipReadiness>;
  selected: boolean;
}) {
  const { status, retry } = readiness;
  const hint = useRef<HTMLParagraphElement>(null);
  const blocked = selected && status !== "loading" && status !== "ready";
  useEffect(() => {
    // Returning from preview confirmation reopens the editor at the top.
    // Keep the reason for stopping visible above the sticky publish controls.
    if (blocked) hint.current?.scrollIntoView({ block: "center" });
  }, [blocked]);
  if (status === "ready") return null;
  const retryable = status !== "loading" && (selected || status === "pending" ||
    status === "error" || status === "unavailable");
  return (
    <p ref={hint} id="membership-readiness" role={blocked ? "alert" : "status"}>
      {messages[status]}{" "}
      {retryable && <button type="button" onClick={retry}>Check again</button>}
    </p>
  );
}
