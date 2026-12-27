"use client";

import Image from "next/image";
import { Check, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isAuthSessionLoading, useAuth } from "@/features/auth/auth-provider";
import { avatarInitial } from "@/features/profile/avatar-initial";
import { observeThumbnail } from "@/features/profile/observe-thumbnail";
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
        : avatarInitial(creator.displayName, creator.username)}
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
  const scope = account ? "This browser only" : "Guest · this browser";
  return (
    <button
      type="button" disabled={isAuthSessionLoading(session)}
      aria-pressed={followed} title={scope}
      data-followed={followed && !error ? true : undefined}
      className={styles.follow} onClick={() => {
        try {
          local.update(creator.profileId, { saved: !followed });
          setError(false);
        } catch {
          setError(true);
        }
      }}
    >
      {error ? "Retry" : followed ? (
        <>
          <span><Check size={14} />Following</span>
          <small aria-hidden>{scope}</small>
        </>
      ) : <><Plus size={15} />Follow</>}
    </button>
  );
}

export function CreatorRow({ creator, showFollow = true }: { creator: Creator; showFollow?: boolean }) {
  const { account } = useAuth();
  const row = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  const original = creator.profileId.startsWith("orbit-");
  const defer = Boolean(account && showFollow && !original && !seen);
  // Share the gallery's viewport observer. Rows skipped during a fast scroll
  // need no subscription request. Keep a mounted control during its mutation.
  useEffect(() => {
    if (defer && row.current) return observeThumbnail(row.current, () => setSeen(true));
  }, [defer]);
  return (
    <div className={styles.row} ref={row} onFocus={() => setSeen(true)}>
      <a href={creatorUrl(creator)}>
        <Avatar creator={creator} />
        <div className={styles.names}>
          <strong>{creator.displayName}</strong>
          <span>@{creator.username}</span>
          {original && <small>Orbit Original</small>}
        </div>
      </a>
      {showFollow && !defer && <Follow creator={creator} />}
    </div>
  );
}
