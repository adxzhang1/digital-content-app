"use client";

import Image from "next/image";
import { Check, Plus } from "lucide-react";
import { useState } from "react";
import { isAuthSessionLoading, useAuth } from "@/features/auth/auth-provider";
import { useEditorial } from "@/features/social/editorial";
import { ProfileSubscriptionButton } from "@/features/subscriptions/profile-subscription-button";
import { creatorUrl, type Creator } from "./catalog";
import styles from "./creator.module.css";

export function Avatar({ creator, size = 44 }: { creator: Creator; size?: number }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className={styles.avatar} style={{ width: size, height: size }} aria-hidden>
      {creator.image?.url && !failed
        ? <Image alt="" src={creator.image.url} width={size} height={size} onError={() => setFailed(true)} />
        : creator.displayName.slice(0, 1).toUpperCase()}
    </span>
  );
}

export function Follow({ creator }: { creator: Creator }) {
  const { account, session } = useAuth();
  const local = useEditorial(account?.userId);
  const [error, setError] = useState(false);
  if (!creator.profileId.startsWith("orbit-")) {
    return <ProfileSubscriptionButton username={creator.username} profileId={creator.profileId} only="follow" compact />;
  }
  const followed = Boolean(local.collection[creator.profileId]?.saved);
  return (
    <button
      type="button" disabled={isAuthSessionLoading(session)}
      aria-pressed={followed} title="Follow this Orbit Original on this device"
      className={styles.follow} onClick={() => {
        try {
          local.update(creator.profileId, { saved: !followed });
          setError(false);
        } catch {
          setError(true);
        }
      }}
    >
      {error ? "Retry" : followed ? <><Check size={15} />Following</> : <><Plus size={15} />Follow</>}
    </button>
  );
}

export function CreatorRow({ creator, showFollow = true }: { creator: Creator; showFollow?: boolean }) {
  return (
    <div className={styles.row}>
      <a href={creatorUrl(creator)}>
        <Avatar creator={creator} />
        <div className={styles.names}>
          <strong>{creator.displayName}</strong>
          <span>@{creator.username}</span>
        </div>
      </a>
      {showFollow && <Follow creator={creator} />}
    </div>
  );
}
