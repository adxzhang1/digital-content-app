"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Aperture, Crown, LockKeyhole, MapPin, Maximize2, Minimize2, UsersRound } from "lucide-react";
import { useAuth } from "@/features/auth/auth-provider";
import { accessPrompt } from "@/features/profile/access-prompt";
import { activePostRefreshOptions, mediaExpiresAt, refreshDelay } from "@/features/profile/media-refresh";
import { useMediaExpiry } from "@/features/profile/use-media-expiry";
import { detailOptions } from "@/features/profile/profile-post-api";
import { postHeadline } from "@/features/profile/profile-data";
import { PostMedia } from "@/features/post-feed/post-media";
import { MediaLoading } from "@/features/post-feed/post-media-image-layer";
import { PostMediaVideoManager } from "@/features/post-feed/post-media-video-manager";
import mediaStyles from "@/features/post-feed/post-feed.module.css";
import { ActionRail } from "@/features/social/action-rail";
import { ProfileSubscriptionButton } from "@/features/subscriptions/profile-subscription-button";
import { UpNext } from "./up-next";
import { OriginalClip } from "./original-clip";
import { creatorUrl, type FeedPost } from "./catalog";
import { Avatar, Follow } from "./creator";
import { previewOnly, withFeedDetail } from "./use-listing-posts";
import styles from "./home.module.css";

function Locked({ post }: { post: FeedPost }) {
  const { account } = useAuth();
  const membership = post.visibility === "MEMBERS";
  return (
    <div className={styles.locked}>
      <div><LockKeyhole size={29} /></div>
      <h2>{membership ? "Members only" : "Followers only"}</h2>
      <p>{accessPrompt(post, post.profile.displayName, Boolean(account))}</p>
      {membership && !account && post.membershipPlan === null ? (
        <a className={styles.creatorLink} href={creatorUrl(post.profile)}>View creator</a>
      ) : (
        <ProfileSubscriptionButton
          username={post.profile.username}
          profileId={post.profileId}
          postId={post.postId}
          only={membership ? "support" : "follow"}
        />
      )}
    </div>
  );
}

function Caption({ post }: { post: FeedPost }) {
  const { location, profile } = post;
  const caption = postHeadline(post);
  const [expanded, setExpanded] = useState(false);
  const long = caption.length > 92 || caption.split("\n").length > 2;
  return (
    <div className={styles.caption}>
      <div className={styles.author}>
        <a href={creatorUrl(profile)}>
          <Avatar creator={profile} size={43} />
          <div>
            <strong>{profile.displayName}</strong>
            <span>@{profile.username}</span>
          </div>
        </a>
        {!post.locked && <Follow creator={profile} />}
      </div>
      {caption && (
        <p data-expanded={expanded || undefined} dir="auto">
          {long && !expanded ? caption.replace(/\s+/g, " ").slice(0, 88) + "…" : caption}
          {long && <button onClick={() => setExpanded(!expanded)}>{expanded ? "Less" : "More"}</button>}
        </p>
      )}
      {location ? (
        <div className={styles.meta}>
          <MapPin size={14} />{location}
          <i />
          <Link href={"/explore/?topic=" + profile.topic}>{profile.topic}</Link>
        </div>
      ) : (
        <div className={styles.meta}>
          {post.visibility === "MEMBERS" ? <><Crown size={15} />Members only<i /></>
            : post.visibility === "FOLLOWERS" && <><UsersRound size={15} />Followers only<i /></>}
          <time dateTime={post.createdAt}>{new Date(post.createdAt).toLocaleDateString("en", { month: "short", day: "numeric" })}</time>
        </div>
      )}
    </div>
  );
}

export function Post({ item, active, next, step }: {
  item: FeedPost;
  active: boolean;
  next: FeedPost[];
  step: (count: number) => void;
}) {
  const { account } = useAuth();
  const [cover, setCover] = useState(true);
  const editorial = item.postId.startsWith("orbit-");
  const delay = refreshDelay(item);
  const detail = useQuery({
    ...activePostRefreshOptions,
    ...detailOptions(item.profile.username, item.postId, account?.userId),
    enabled: !editorial && active && (!item.locked || item.checkFollowerAccess === true),
    initialData: !editorial && !item.locked && delay !== false && delay > 0 ? item : undefined,
  });
  const post = withFeedDetail(item, detail.data);
  // A cached page can outlive the CDN signatures in it. Never preload
  // expired previews or mount a player while requesting fresh credentials.
  const awaitingMedia = useMediaExpiry(editorial || post.locked ? Infinity : mediaExpiresAt(post));
  const restricted = awaitingMedia && post.visibility !== "PUBLIC";
  const first = post.media[0];
  const hlsUrl = first?.sources?.hls?.url;
  const video = active && !post.locked && !awaitingMedia && hlsUrl ? {
    postId: post.postId,
    mediaItemId: first.mediaId,
    hlsUrl,
    renew: async () => {
      const { data } = await detail.refetch({ throwOnError: true });
      const url = data?.media.find(m => m.mediaId === first.mediaId)?.sources?.hls?.url;
      if (!url) throw new Error("Video unavailable");
      return url;
    },
  } : null;

  return (
    <article className={styles.post} aria-label={"Post by " + item.profile.displayName}>
      <div className={styles.card}>
        {post.locked && !post.checkFollowerAccess ? <Locked post={post} /> : awaitingMedia || post.checkFollowerAccess ? (
          active && detail.isError && !detail.isFetching ? (
            <button type="button" className={mediaStyles.videoError} onClick={() => void detail.refetch()}>
              Retry loading media
            </button>
          ) : <MediaLoading />
        ) : (
          <div className={mediaStyles.mediaStage}>
            {editorial && post.clip && active ? (
              <OriginalClip src={post.clip} poster={first?.url} cover={cover} />
            ) : video ? (
              <PostMediaVideoManager activeVideo={video} isImageCover={cover}>
                <PostMedia post={post} isActive={active} isImageCover={cover} thumbnail={null} />
              </PostMediaVideoManager>
            ) : (
              <PostMedia post={post} isActive={active} isImageCover={cover} thumbnail={null} />
            )}
            {editorial && (
              <Link href="/about/#originals" className={styles.original}>
                <Aperture size={15} />Orbit Original
              </Link>
            )}
            <button className={styles.fit} type="button"
              onClick={() => setCover(!cover)} title={cover ? "Fit to frame" : "Fill frame"}
              aria-label={cover ? "Fit to frame" : "Fill frame"}>
              {cover ? <Maximize2 size={17} /> : <Minimize2 size={17} />}
            </button>
          </div>
        )}
      </div>
      <div className={styles.story}>
        <Caption post={restricted ? previewOnly(post) : post} />
        {!restricted && <ActionRail profile={post.profile} post={post} active={active} />}
        {active && <UpNext posts={next} step={step} />}
      </div>
    </article>
  );
}
