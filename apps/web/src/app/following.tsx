"use client";

import { useAuth } from "@/features/auth/auth-provider";
import { SupportButton } from "@/features/billing/membership";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import {
  getSubscriptions,
  subscriptionsQueryKey,
} from "@/features/subscriptions/subscription-api";
import { ProfilePostGrid } from "./profiles/[username]/profile-post-grid";
import styles from "./page.module.css";

export function Following() {
  const { account } = useAuth();
  const params = useSearchParams();
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: subscriptionsQueryKey,
    queryFn: getSubscriptions,
  });
  if (isPending) return <p role="status">Loading subscriptions…</p>;
  if (isError)
    return (
      <p role="alert">
        Couldn’t load subscriptions.{" "}
        <button onClick={() => void refetch()}>Try again</button>
      </p>
    );
  const selected =
    data.find((profile) => profile.username === params.get("creator")) ??
    data[0];
  if (!selected)
    return (
      <div className={styles.intro}>
        <h2>Find your first creator</h2>
        <p>Look up a username above and subscribe to bring their posts here.</p>
        <Link href="/me">Go to your profile to publish a post →</Link>
      </div>
    );
  return (
    <>
      <nav aria-label="Subscribed creators" className={styles.creators}>
        {data.map((profile) => (
          <Link
            key={profile.profileId}
            href={"/?creator=" + encodeURIComponent(profile.username)}
            scroll={false}
            aria-current={profile === selected ? "page" : undefined}
          >
            <span>
              {profile.image?.url ? (
                <img alt="" src={profile.image.url} />
              ) : (
                profile.displayName[0]?.toUpperCase()
              )}
            </span>
            <strong>{profile.username}</strong>
          </Link>
        ))}
      </nav>
      <div className={styles.creatorBar}>
        <div>
          <h2>{selected.displayName}</h2>
          <Link href={"/profiles/" + encodeURIComponent(selected.username)}>
            View profile →
          </Link>
        </div>
        {account && (
          <SupportButton
            key={account.userId + ":" + selected.profileId}
            account={account}
            creator={{
              profileId: selected.profileId,
              username: selected.username,
            }}
          />
        )}
      </div>
      <ProfilePostGrid key={selected.profileId} username={selected.username} />
    </>
  );
}
