"use client";

import { recordIdPattern } from "@digital-content/core/ids";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Check, Ticket } from "lucide-react";
import { Modal } from "@/ui/modal";
import { useAuth } from "@/features/auth/auth-provider";
import type { AppAccount } from "@/features/auth/account-api";
import {
  canJoin,
  checkoutStatus,
  membershipLabel,
  monthlyPrice,
  needsBillingReview,
  type BillingAction,
  type BillingConfig,
  type Offer,
} from "./billing";
import { fetchMemberships, fetchOffer, openStripe } from "./billing-api";
import { MemberPass } from "./member-pass";
import styles from "./membership.module.css";

export function useMemberships(checkoutProfileId?: string) {
  const { account, firebaseUser } = useAuth();
  const query = useInfiniteQuery({
    enabled: Boolean(account && firebaseUser),
    queryKey: ["memberships", account?.userId, checkoutProfileId ?? null],
    queryFn: ({ pageParam, signal }) => {
      if (!firebaseUser) throw new Error("Sign in to continue.");
      return fetchMemberships({ uid: firebaseUser.uid, signal }, pageParam, checkoutProfileId);
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    // The Checkout redirect can beat Stripe's webhook. Only the API can
    // confirm activation. Avoid long-lived polling if reconciliation fails.
    refetchInterval: ({ state }) =>
      state.data && !state.error && state.dataUpdateCount < 6 &&
      checkoutStatus(state.data.pages[0], checkoutProfileId) === "waiting" ? 3_000 : false,
  });
  const first = query.data?.pages[0];
  const creatorStatus = query.isPending ? "loading" :
    query.isError || !first ? "error" :
    first.creatorStatus === "unlinked" ? "inactive" :
    first.creatorStatus;
  return { ...query, creatorStatus, first };
}

function TestMode({ mode }: Pick<BillingConfig, "mode">) {
  if (mode !== "test") return null;
  return <span className={styles.badge}>Stripe test mode</span>;
}

function BillingHelp() {
  return <Link className={styles.help} href="/help/?category=BILLING">Get billing help</Link>;
}

function StripeLink({
  action,
  profileId,
  label,
}: {
  action: BillingAction;
  profileId?: string;
  label: string;
}) {
  const { firebaseUser, account } = useAuth();
  const active = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, [firebaseUser, account?.userId, action, profileId]);
  const request = useMutation({
    gcTime: 0,
    networkMode: "always",
    retry: false,
    mutationFn: openStripe,
  });

  function begin() {
    if (!firebaseUser || !account || request.isPending || active.current || document.hidden) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    const cancel = () => {
      controller.abort();
      // Token refresh and response parsing can outlive the transport.
      // Leave the original screen ready for a new, explicit click.
      active.current = null;
      request.reset();
    };
    // The user may switch away without unmounting the page. An AbortSignal
    // also removes all these listeners when the request settles.
    window.addEventListener("pagehide", cancel, { signal });
    window.addEventListener("popstate", cancel, { signal });
    window.addEventListener("offline", cancel, { signal });
    document.addEventListener("visibilitychange", cancel, { signal });
    document.addEventListener("orbit:dialogchange", cancel, { signal });
    request.mutate({
      action, profileId, source: window.location.href, uid: firebaseUser.uid, signal,
    }, {
      onSettled() {
        controller.abort();
        if (active.current === controller) active.current = null;
      },
    });
  }

  return (
    <div className={styles.link}>
      <button
        type="button"
        className={action === "portal" ? styles.trigger : styles.primary}
        disabled={!firebaseUser || !account || request.isPending}
        onClick={begin}
      >
        {request.isPending ? "Opening Stripe…" : label}
        <ArrowUpRight size={16} aria-hidden />
      </button>
      {request.error && (
        <p role="alert">
          {request.error instanceof TypeError || request.error instanceof SyntaxError
            ? "Could not reach Stripe. Check your connection and try again."
            : request.error.message}{" "}
          <BillingHelp />
        </p>
      )}
    </div>
  );
}

function BillingError({ retry }: { retry: () => void }) {
  return (
    <p className={styles.message} role="alert">
      Couldn’t load memberships.{" "}
      <button type="button" onClick={retry}>Try again</button>{" "}
      <BillingHelp />
    </p>
  );
}

export function CreatorBilling({ emailVerified }: { emailVerified: boolean }) {
  const { first: data, isError, refetch, creatorStatus } = useMemberships();
  if (isError || creatorStatus === "unavailable") return <BillingError retry={refetch} />;
  if (!data) return <p role="status">Checking payout status…</p>;

  const ready = creatorStatus === "ready";
  const pending = creatorStatus === "pending";
  return (
    <section className={styles.creator} aria-label="Creator memberships">
      <MemberPass className={styles.artwork} />
      <div className={styles.description}>
        <div className={styles.heading}>
          <h2>Paid memberships</h2>
          <TestMode mode={data.mode} />
        </div>
        {data.enabled ? (
          <>
            {data.acceptingNewMemberships === false && <p>New memberships are temporarily paused.</p>}
            <p>
              {ready
                ? "Payouts connected. You can publish members-only posts."
                : pending
                  ? "Stripe is reviewing your details or needs more information. Complete setup before publishing members-only posts."
                  : "Connect your Stripe account to publish members-only posts and receive payouts."}
            </p>
            <p>
              Members pay <strong>{monthlyPrice(data)} USD per month</strong> before tax.
              {typeof data.platformFeePercent === "number" &&
                ` Orbit’s platform fee is ${data.platformFeePercent}%.`}
            </p>
            {emailVerified ? (
              <StripeLink
                action="connect"
                label={ready ? "View payouts" : pending ? "Review setup" : "Connect Stripe"}
              />
            ) : (
              <p>Verify your email to connect Stripe.</p>
            )}
          </>
        ) : (
          <p>
            Paid memberships aren’t available yet. Share exclusive posts with
            followers for free.
          </p>
        )}
      </div>
    </section>
  );
}

type Creator = { profileId: string; username: string };

export function SupportButton({
  account,
  creator,
  showUnavailable = false,
}: {
  account: AppAccount;
  creator: Creator;
  showUnavailable?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { firebaseUser } = useAuth();
  const { data, isError, refetch } = useQuery({
    enabled: Boolean(firebaseUser && account.profileId !== creator.profileId),
    queryKey: ["billing", "offer", account.userId, creator.profileId],
    queryFn: ({ signal }) => {
      if (!firebaseUser) throw new Error("Sign in to continue.");
      return fetchOffer({ uid: firebaseUser.uid, signal }, creator.profileId);
    },
    refetchOnWindowFocus: true,
    staleTime: 30_000,
  });
  if (isError) return <BillingError retry={refetch} />;
  if (!data) return null;
  const join = canJoin(data);
  if (!data.enabled || (!join && !data.membership)) {
    return showUnavailable ? (
      <div className={styles.closedOffer}>
        <span>Memberships aren’t available right now.</span>
        <a className={styles.trigger} href={`/profiles/${encodeURIComponent(creator.username)}/`}>
          View creator <ArrowUpRight size={16} aria-hidden />
        </a>
      </div>
    ) : null;
  }
  if (!join) {
    return <Link className={styles.trigger} href="/me/subscriptions/">Manage membership</Link>;
  }
  return (
    <>
      <button className={styles.trigger} type="button" onClick={() => setOpen(true)}>
        <Ticket size={17} aria-hidden />
        Join · {monthlyPrice(data)}/mo
        <TestMode mode={data.mode} />
      </button>
      {/* Keep payment terms independent of each post or profile's text styles. */}
      {open && createPortal(
        <CheckoutDialog
          offer={data}
          creator={creator}
          onClose={() => setOpen(false)}
        />,
        document.body,
      )}
    </>
  );
}

function CheckoutDialog({
  offer,
  creator,
  onClose,
}: {
  offer: Offer;
  creator: Creator;
  onClose: () => void;
}) {
  return (
    <Modal title="Join membership" onClose={onClose}>
      <div className={styles.checkout}>
        <div className={styles.summary}>
          <div>
            <TestMode mode={offer.mode} />
            <strong>@{creator.username}</strong>
            <span>{monthlyPrice(offer)} USD / month</span>
          </div>
          <MemberPass className={styles.artwork} />
        </div>
        <div className={styles.benefit}>
          <Check size={18} aria-hidden />
          Access all members-only posts
        </div>
        <p>
          Your subscription renews monthly until canceled. Manage payment
          details or cancel from Memberships. You’ll review the total on Stripe
          before paying.
        </p>
        <StripeLink action="checkout" profileId={creator.profileId} label="Continue to Stripe" />
      </div>
    </Modal>
  );
}

export function Memberships({
  checkout,
  profileId,
}: {
  checkout: string | null;
  profileId: string | null;
}) {
  const target = checkout === "success" && profileId && recordIdPattern.test(profileId)
    ? profileId : undefined;
  const query = useMemberships(target);
  const { first: data, isError, refetch, isFetching } = query;
  if (isError && !data) return <BillingError retry={refetch} />;
  if (!data) return <p role="status">Loading memberships…</p>;
  // A pinned Checkout record may reappear in its normal sort position.
  const records = new Map(query.data?.pages.flatMap(page =>
    page.memberships.map(item => [item.profileId, item] as const),
  ));
  if (!data.enabled && !records.size && !query.hasNextPage && !checkout && !isError) {
    return (
      <section className={styles.unavailable} aria-label="Paid memberships">
        <Ticket size={18} aria-hidden />
        <p>Paid memberships aren’t available yet.</p>
      </section>
    );
  }
  const reviewRenewals = Array.from(records.values()).some(needsBillingReview);
  const status = checkoutStatus(data, target);
  return (
    <section className={styles.list} aria-label="Paid memberships">
      <div className={styles.intro}>
        {!records.size && <MemberPass className={styles.artwork} />}
        <div className={styles.heading}>
          <h2>Paid memberships</h2>
          <TestMode mode={data.mode} />
        </div>
        {!data.enabled ? (
          checkout === "success" ? (
            <p role="status">
              Billing is unavailable. We can’t confirm this payment. Check your Stripe receipt before trying again.{" "}
              <BillingHelp />
            </p>
          ) : (
            <p>Paid memberships aren’t available yet. You can still follow creators for free.</p>
          )
        ) : data.acceptingNewMemberships === false ? (
          <p>New memberships are temporarily paused. Existing subscriptions can still renew.</p>
        ) : !records.size && !status && !query.hasNextPage && (
          <p>Join a creator to unlock their members-only posts.</p>
        )}
      </div>
      {data.enabled && checkout === "cancel" && (
        <p role="status">Checkout closed.</p>
      )}
      {status === "confirmed" && (
        <p role="status" className={styles.confirmed}>Your membership is active. Open the creator’s profile to see exclusive posts.</p>
      )}
      {status === "waiting" && (
        <p role="status" className={styles.message}>
          Waiting for payment confirmation from Stripe. This can take a few
          minutes.{" "}
          <button type="button" disabled={isFetching} onClick={() => void refetch()}>
            {isFetching ? "Checking…" : "Check again"}
          </button>{" "}
          <BillingHelp />
        </p>
      )}
      {data.enabled && Array.from(records.values(), item => (
        <div className={styles.row} key={item.profileId}>
          <div>
            <a href={`/profiles/${encodeURIComponent(item.username)}/`}>
              {item.displayName}
            </a>
            <p>@{item.username}</p>
          </div>
          <div className={styles.status}>
            {item.active && <strong>{monthlyPrice(data)} / month</strong>}
            <p>{membershipLabel(item)}</p>
          </div>
        </div>
      ))}
      {isError && <BillingError retry={query.isFetchNextPageError ? query.fetchNextPage : refetch} />}
      {query.hasNextPage && !isError && (
        <button type="button" className={styles.trigger} disabled={isFetching} onClick={() => void query.fetchNextPage()}>
          {query.isFetchingNextPage ? "Loading…" : "Load more memberships"}
        </button>
      )}
      {reviewRenewals && (
        <p>
          A subscription can still renew while access is unavailable.{" "}
          {data.portalAvailable ? "Open Manage billing to review or cancel it." : <BillingHelp />}
        </p>
      )}
      {data.enabled && data.portalAvailable && (
        <StripeLink label="Manage billing" action="portal" />
      )}
    </section>
  );
}
