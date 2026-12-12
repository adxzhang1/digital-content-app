"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Modal } from "@/app/modal";
import { useAuth } from "@/features/auth/auth-provider";
import type { AppAccount } from "@/features/auth/account-api";
import {
  beginCheckout,
  demoBilling,
  isActive,
  periodEnd,
  plan,
  type BillingAction,
  type Creator,
  type Membership,
} from "./demo-billing";
import styles from "./membership.module.css";

const price = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: plan.currency,
}).format(plan.unitAmount / 100);
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format;
const billingKey = (account: AppAccount) => [
  "demo-memberships",
  account.userId,
];

function useMemberships(account: AppAccount) {
  const [now, setNow] = useState(() => Date.now());
  const query = useQuery({
    queryKey: billingKey(account),
    queryFn: () => demoBilling(window.localStorage, account).list(),
    staleTime: 0,
    networkMode: "always",
    refetchOnWindowFocus: true,
  });
  const { refetch } = query;
  useEffect(() => {
    const refresh = () => {
      setNow(Date.now());
      void refetch();
    };
    const timer = window.setInterval(() => setNow(Date.now()), 60000);
    window.addEventListener("storage", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("storage", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [refetch]);
  return { query, now };
}

type Props = { account: AppAccount; creator: Creator };

export function SupportButton({ account, creator }: Props) {
  const { query, now } = useMemberships(account);
  if (account.profileId === creator.profileId || query.isPending) return null;
  if (query.isError)
    return (
      <button className={styles.trigger} onClick={() => void query.refetch()}>
        Retry demo billing
      </button>
    );
  const membership = query.data.find(
    (record) =>
      record.creator.profileId === creator.profileId && isActive(record, now),
  );
  return (
    <MembershipButton
      account={account}
      creator={creator}
      membership={membership}
    />
  );
}

export function Memberships() {
  const { account } = useAuth();
  return account ? (
    <MembershipList account={account} key={account.userId} />
  ) : null;
}

function MembershipList({ account }: { account: AppAccount }) {
  const { query, now } = useMemberships(account);
  if (query.isError)
    return (
      <p role="alert">
        Demo memberships unavailable.{" "}
        <button onClick={() => void query.refetch()}>Retry</button>
      </p>
    );
  if (!query.data?.length) return null;
  const active = query.data.filter((item) => isActive(item, now));
  return (
    <section className={styles.list} aria-label="Demo memberships">
      <h2>
        Creator memberships <span className={styles.badge}>Demo</span>
      </h2>
      <p>Saved in this browser only. No money changes hands.</p>
      {active.map((item) => (
        <div className={styles.row} key={item.id}>
          <div>
            <Link
              href={"/profiles/" + encodeURIComponent(item.creator.username)}
            >
              @{item.creator.username}
            </Link>
            <p>
              {price} / month · {item.cancelAt ? "Ends" : "Renews"}{" "}
              {date(item.cancelAt ?? periodEnd(item.startedAt, now))}
            </p>
          </div>
          <MembershipButton
            account={account}
            creator={item.creator}
            membership={item}
            compact
          />
        </div>
      ))}
      {!active.length && <p>No active memberships.</p>}
      <details>
        <summary>Demo payment history</summary>
        {query.data.map((item) => (
          <div className={styles.row} key={item.id}>
            <div>
              <strong>@{item.creator.username}</strong>
              <p>
                Initial checkout · {date(item.startedAt)} ·{" "}
                {isActive(item, now) ? "Approved" : "Ended"}
              </p>
            </div>
            <strong>{price}</strong>
          </div>
        ))}
      </details>
      <h2>Free subscriptions</h2>
    </section>
  );
}

function MembershipButton({
  account,
  creator,
  membership,
  compact,
}: Props & { membership?: Membership; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={styles.trigger}
        onClick={() => setOpen(true)}
      >
        {compact
          ? "Manage"
          : membership
            ? "Manage membership"
            : "Support · " + price + "/mo"}
        {!compact && <span className={styles.badge}>Demo</span>}
      </button>
      {open && (
        <BillingDialog
          account={account}
          creator={creator}
          membership={membership}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function BillingDialog({
  account,
  creator,
  membership,
  onClose,
}: Props & { membership?: Membership; onClose: () => void }) {
  const client = useQueryClient();
  const [session] = useState(() =>
    membership ? null : beginCheckout(account, creator),
  );
  const [decline, setDecline] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [now] = useState(() => Date.now());

  function submit(action: BillingAction) {
    try {
      const records = demoBilling(window.localStorage, account).submit(action);
      client.setQueryData(billingKey(account), records);
      setResult(
        action.type === "checkout"
          ? "Membership started"
          : action.type === "cancel"
            ? "Renewal canceled"
            : "Renewal resumed",
      );
      setError("");
    } catch (error) {
      setError(error instanceof Error ? error.message : "Please try again.");
      void client.invalidateQueries({ queryKey: billingKey(account) });
    }
  }
  const end =
    membership?.cancelAt ?? periodEnd(membership?.startedAt ?? now, now);
  return (
    <Modal
      title={result || (membership ? "Manage membership" : "Creator checkout")}
      onClose={onClose}
    >
      <div className={styles.checkout}>
        <div className={styles.banner}>
          <span className={styles.badge}>Stripe demo</span> No real payments or
          payouts.
        </div>
        <div className={styles.row}>
          <div>
            <strong>@{creator.username}</strong>
            <p>Monthly supporter membership</p>
          </div>
          <strong>{price} USD</strong>
        </div>
        {result ? (
          <>
            <p role="status">
              {result}.{" "}
              {membership?.cancelAt
                ? "Your demo membership ends"
                : "Next simulated renewal"}{" "}
              {date(end)}.
            </p>
            <button className={styles.primary} onClick={onClose}>
              Done
            </button>
          </>
        ) : membership ? (
          <>
            <p>
              Started {date(membership.startedAt)} ·{" "}
              {membership.cancelAt ? "Ends" : "Renews"} {date(end)}
            </p>
            <p>
              {membership.cancelAt
                ? "Resume monthly renewals to keep this membership after the end date."
                : "Cancel renewal to end this membership after the current month. Your free subscription stays unchanged."}
            </p>
            <button
              className={membership.cancelAt ? styles.primary : styles.cancel}
              onClick={() =>
                submit({
                  type: membership.cancelAt ? "resume" : "cancel",
                  id: membership.id,
                })
              }
            >
              {membership.cancelAt ? "Resume renewal" : "Cancel renewal"}
            </button>
          </>
        ) : session ? (
          <>
            <p>For {account.email}</p>
            <fieldset>
              <legend>Choose a demo card</legend>
              {[false, true].map((value) => (
                <label key={String(value)}>
                  <input
                    type="radio"
                    name="demo-card"
                    checked={decline === value}
                    onChange={() => {
                      setDecline(value);
                      setError("");
                    }}
                  />
                  <span>Visa •••• {value ? "0002" : "4242"}</span>
                  <small>{value ? "Decline" : "Approve"}</small>
                </label>
              ))}
            </fieldset>
            <div className={styles.row}>
              Demo total today <strong>{price} USD</strong>
            </div>
            <p>
              Simulates {price} monthly starting today. Cancel anytime in
              Subscriptions. This demo stays in this browser and doesn’t change
              post access.
            </p>
            <button
              className={styles.primary}
              onClick={() =>
                submit({
                  type: "checkout",
                  session,
                  outcome: decline ? "declined" : "approved",
                })
              }
            >
              Simulate payment · {price}
            </button>
          </>
        ) : (
          <p>This membership ended. Close and reopen checkout to rejoin.</p>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
