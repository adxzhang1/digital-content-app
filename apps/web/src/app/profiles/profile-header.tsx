"use client";

import Link from "next/link";
import Image from "next/image";
import { PencilLine } from "lucide-react";
import { CopyLink } from "@/app/copy-link";
import { useAuth } from "@/features/auth/auth-provider";
import type { Profile } from "@/features/profile/profile-data";
import { ProfileSubscriptionButton } from "@/features/subscriptions/profile-subscription-button";
import styles from "./profile-layout.module.css";

export function ProfileHeader({ profile }: { profile: Profile }) {
  const { username, displayName, image, counts, bio, profileId } = profile;
  const { account } = useAuth();
  const suffix = counts.partial ? "+" : "";

  return (
    <section className={styles.profile} aria-label="Profile">
      <div className={styles.avatar}>
        {image?.url ? (
          <Image alt="" src={image.url} width={150} height={150} unoptimized />
        ) : (
          <span aria-hidden>{displayName[0]?.toUpperCase() || username[0].toUpperCase()}</span>
        )}
      </div>
      <div className={styles.identity}>
        <h1>{displayName}</h1>
        <span>@{username}</span>
        <dl className={styles.counts} aria-label="Profile counts">
          <div>
            <dt>{counts.posts === 1 ? "post" : "posts"}</dt>
            <dd>{counts.posts.toLocaleString("en")}{suffix}</dd>
          </div>
          <div>
            <dt>{counts.likes === "1" ? "like" : "likes"}</dt>
            <dd>{counts.likes}{suffix}</dd>
          </div>
        </dl>
      </div>
      {bio && <p className={styles.bio}>{bio}</p>}
      <div className={styles.actions}>
        {account?.profileId === profileId ? (
          <Link href="/me/" className={styles.pill}><PencilLine size={16} aria-hidden /> Creator Studio</Link>
        ) : (
          <ProfileSubscriptionButton username={username} profileId={profileId} />
        )}
        <CopyLink className={styles.pill} label="Copy link" path={`/profiles/${username}/`} />
      </div>
    </section>
  );
}
