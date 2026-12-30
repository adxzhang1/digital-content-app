"use client";

import Link from "next/link";
import Image from "next/image";
import { Crown, Link2, Orbit as Planet, PencilLine } from "lucide-react";
import { CopyLink } from "@/ui/copy-link";
import { useAuth } from "@/features/auth/auth-provider";
import { signInLink } from "@/features/auth/flow";
import { avatarInitial } from "@/features/profile/avatar-initial";
import type { Profile, ProfilePostSummary } from "@/features/profile/profile-data";
import { monthlyPrice } from "@/features/billing/billing";
import { ProfileSubscriptionButton } from "@/features/subscriptions/profile-subscription-button";
import styles from "./profile-layout.module.css";

export function ProfileHeader({ profile, memberPost }: {
  profile: Profile;
  memberPost?: ProfilePostSummary;
}) {
  const { username, displayName, image, counts, bio, profileId } = profile;
  const { account } = useAuth();
  const suffix = counts.partial ? "+" : "";
  const path = `/profiles/${username}/`;
  const plan = memberPost?.membershipPlan;
  const price = plan ? ` · ${monthlyPrice(plan)}/mo${plan.mode === "test" ? " (test)" : ""}` : "";

  return (
    <section className={styles.profile} aria-label="Profile">
      <div className={styles.portrait} aria-hidden>
        <div className={styles.print}>
          {image?.url ? (
            <Image alt="" src={image.url} width={180} height={180} unoptimized loading="eager" />
          ) : (
            <span>{avatarInitial(displayName, username)}</span>
          )}
        </div>
        <svg viewBox="0 0 58 58" fill="currentColor">
          <path d="M23 3Q25 29 45 29Q25 31 23 55Q20 31 1 29Q20 27 23 3Z" />
          <path d="M46 0Q47 11 57 12Q47 13 46 24Q45 13 35 12Q45 11 46 0Z" />
        </svg>
      </div>
      <div className={styles.identity}>
        <h1>{displayName}</h1>
        <div className={styles.details}>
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
      </div>
      {bio && <p className={styles.bio}>{bio}</p>}
      <div className={styles.actions}>
        {account?.profileId === profileId ? (
          <Link href="/me/" className={styles.pill}><PencilLine size={16} aria-hidden /> Creator Studio</Link>
        ) : (
          <>
            <ProfileSubscriptionButton username={username} profileId={profileId} />
            {account && (
              <Link href={`/orbits/?add=${encodeURIComponent(username)}`} className={styles.pill}>
                <Planet size={16} aria-hidden /> Add to orbit
              </Link>
            )}
            {!account && memberPost && plan !== null && (
              <Link href={signInLink(path)} className={styles.pill} aria-label={"Sign in to join" + price}>
                <Crown size={16} aria-hidden />
                <span className={styles.join}><span>Sign in to </span>join{price}</span>
              </Link>
            )}
          </>
        )}
      </div>
      <div className={styles.share}>
        <Link2 size={16} aria-hidden />
        <CopyLink label="Copy link" path={path} />
      </div>
    </section>
  );
}
