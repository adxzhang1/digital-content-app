"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowUpRight, CreditCard, Crown, LockKeyhole, Wallet } from "lucide-react";
import { Modal } from "@/app/modal";
import { useAuth } from "@/features/auth/auth-provider";
import type { AppAccount } from "@/features/auth/account-api";
import {
  canJoin,
  checkoutStatus,
  membershipLabel,
  monthlyPrice,
  type BillingAction,
  type BillingConfig,
  type Offer,
} from "./billing";
import { fetchMemberships, fetchOffer, openStripe } from "./billing-api";
import styles from "./membership.module.css";

export function useMemberships(checkoutProfileId?: string) {
  const { account } = useAuth();
  const query = useQuery({
    enabled: Boolean(account),
    queryKey: ["memberships", account?.userId],
    queryFn: fetchMemberships,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    // The Checkout redirect can beat Stripe's webhook. Only the API can
    // confirm activation. Avoid long-lived polling if reconciliation fails.
    refetchInterval: ({ state }) =>
      state.data && !state.error && state.dataUpdateCount < 6 &&
      checkoutStatus(state.data, checkoutProfileId) === "waiting" ? 3_000 : false,
  });
  const creatorStatus = query.isPending ? "loading" :
    query.isError ? "error" :
    query.data.creatorStatus === "unlinked" ? "inactive" :
    query.data.creatorStatus;
  return { ...query, creatorStatus };
}

function TestMode({ mode }: Pick<BillingConfig, "mode">) {
  if (mode !== "test") return null;
  return <span className={styles.badge}>Stripe test mode</span>;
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
  const request = useMutation({
    mutationFn: () => openStripe(action, profileId),
  });
  return (
    <div className={styles.link}>
      <button
        type="button"
        className={action === "checkout" ? styles.primary : styles.trigger}
        disabled={request.isPending}
        onClick={() => request.mutate()}
      >
        {request.isPending ? "Opening Stripe…" : label}
        <ArrowUpRight size={16} aria-hidden />
      </button>
      {request.error && (
        <p role="alert">
          {request.error instanceof TypeError || request.error instanceof SyntaxError
            ? "Could not reach Stripe. Check your connection and try again."
            : request.error.message}
        </p>
      )}
    </div>
  );
}

function BillingError({ retry }: { retry: () => void }) {
  return (
    <p className={styles.message} role="alert">
      Couldn’t load memberships.{" "}
      <button type="button" onClick={retry}>Try again</button>
    </p>
  );
}

export function CreatorBilling() {
  const { data, isError, refetch, creatorStatus } = useMemberships();
  if (isError) return <BillingError retry={refetch} />;
  if (!data) return <p role="status">Checking payout status…</p>;

  const ready = creatorStatus === "ready";
  const pending = creatorStatus === "pending";
  return (
    <section className={styles.creator} aria-label="Creator memberships">
      <div className={styles.heading}>
        <Wallet size={19} aria-hidden />
        <h2>Paid memberships</h2>
        <TestMode mode={data.mode} />
      </div>
      {data.enabled ? (
        <>
          <p>
            {ready
              ? "Payouts connected. You can publish members-only posts."
              : pending
                ? "Stripe is reviewing your details or needs more information. Complete setup before publishing members-only posts."
                : "Connect your Stripe account to publish members-only posts and receive payouts."}
          </p>
          <strong>{monthlyPrice(data)} USD per member each month</strong>
          <StripeLink
            action="connect"
            label={ready ? "View payouts" : pending ? "Review setup" : "Connect Stripe"}
          />
        </>
      ) : (
        <p>
          Paid memberships aren’t available yet. Share exclusive posts with
          followers for free.
        </p>
      )}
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
  const { data, isError, refetch } = useQuery({
    enabled: account.profileId !== creator.profileId,
    queryKey: ["membership-offer", account.userId, creator.profileId],
    queryFn: () => fetchOffer(creator.profileId),
    refetchOnWindowFocus: true,
    staleTime: 30_000,
  });
  if (isError) return <BillingError retry={refetch} />;
  if (!data) return null;
  const join = canJoin(data);
  if (!data.enabled || (!join && !data.membership)) {
    return showUnavailable ? <p className={styles.message}>Memberships unavailable</p> : null;
  }
  if (!join) {
    return <Link className={styles.trigger} href="/me/subscriptions/">Manage membership</Link>;
  }
  return (
    <>
      <button className={styles.trigger} type="button" onClick={() => setOpen(true)}>
        <Crown size={16} aria-hidden />
        Join · {monthlyPrice(data)}/mo
        <TestMode mode={data.mode} />
      </button>
      {open && (
        <CheckoutDialog
          offer={data}
          creator={creator}
          onClose={() => setOpen(false)}
        />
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
        <TestMode mode={offer.mode} />
        <div className={styles.row}>
          <strong>@{creator.username}</strong>
          <strong>{monthlyPrice(offer)} USD / month</strong>
        </div>
        <div className={styles.heading}>
          <LockKeyhole size={18} aria-hidden />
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
  const target = (checkout === "success" && profileId) || undefined;
  const { data, isError, refetch, isFetching } = useMemberships(target);
  if (isError) return <BillingError retry={refetch} />;
  if (!data) return <p role="status">Loading memberships…</p>;
  const status = checkoutStatus(data, target);
  return (
    <section className={styles.list} aria-label="Paid memberships">
      <div className={styles.heading}>
        <CreditCard aria-hidden size={20} />
        <h2>Paid memberships</h2>
        <TestMode mode={data.mode} />
      </div>
      {data.enabled && checkout === "cancel" && (
        <p role="status">Checkout closed.</p>
      )}
      {status === "confirmed" && (
        <p role="status">Your membership is active. Open the creator’s profile to see exclusive posts.</p>
      )}
      {status === "waiting" && (
        <p role="status" className={styles.message}>
          Waiting for payment confirmation from Stripe. This can take a few
          minutes.{" "}
          <button type="button" disabled={isFetching} onClick={() => void refetch()}>
            {isFetching ? "Checking…" : "Check again"}
          </button>
        </p>
      )}
      {!data.enabled ? (
        <p>Paid memberships aren’t available yet. You can still follow creators for free.</p>
      ) : !data.memberships.length ? (
        !status && <p>Join a creator to unlock their members-only posts.</p>
      ) : (
        data.memberships.map(item => (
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
        ))
      )}
      {data.enabled && data.portalAvailable && (
        <StripeLink label="Manage billing" action="portal" />
      )}
    </section>
  );
}
