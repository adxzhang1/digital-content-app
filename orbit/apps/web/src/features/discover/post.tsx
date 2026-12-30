"use client";

import Link from "next/link";
import { useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Aperture, BookOpen, Crown, LockKeyhole, MapPin, Maximize2, Minimize2, UsersRound } from "lucide-react";
import { Modal } from "@/ui/modal";
import { useAuth } from "@/features/auth/auth-provider";
import { accessPrompt } from "@/features/profile/access-prompt";
import { Avatar } from "@/features/profile/avatar";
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
import { Follow } from "./creator";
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

// Fit whole words including the ellipsis in the actual display font. A long
// unspaced line can still be shortened at a grapheme boundary (e.g. 👩🏽‍🎨).
function fitExcerpt(text: string, fits: (candidate: string) => boolean) {
  if (fits(text)) return null;
  const line = text.replace(/\s+/gu, " ").trim();
  function fit(ends: number[]) {
    let start = 0, end = ends.length;
    while (start < end) {
      const mid = Math.floor((start + end) / 2);
      if (fits(line.slice(0, ends[mid]) + "…")) start = mid + 1;
      else end = mid;
    }
    return ends[start - 1] ?? 0;
  }
  const words = Array.from(line.matchAll(/\s/gu), match => match.index);
  let cut = fit(words);
  if (!cut && typeof Intl.Segmenter === "function") {
    const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    cut = fit(Array.from(graphemes.segment(line), part => part.index));
  }
  return cut;
}

function CaptionReader({ caption, preview, clipped }: { caption: string; preview: boolean; clipped: boolean }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  if (!clipped && !open) return null;
  const label = preview ? "preview" : "caption";

  function close() {
    setOpen(false);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }

  return (
    <>
      <button ref={trigger} type="button" className={styles.readCaption}
        aria-label={"Read full " + label} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <BookOpen size={16} aria-hidden />
        <span>Read full </span>{label}
      </button>
      {open && (
        <Modal title={preview ? "Public preview" : "Caption"} dismissOnBackdrop onClose={close}>
          <div className={mediaStyles.fullCaption} role="region" tabIndex={0} dir="auto"
            aria-label={preview ? "Full public preview" : "Full caption"}>
            {caption}
          </div>
        </Modal>
      )}
    </>
  );
}

function useExcerpt(caption: string) {
  const paragraph = useRef<HTMLParagraphElement>(null);
  const [cut, setCut] = useState<number | null>(null);

  useLayoutEffect(() => {
    const box = paragraph.current;
    if (!box) return;
    let measured = "";
    function measure() {
      const width = box?.getBoundingClientRect().width;
      if (!box || !width) return;
      const style = getComputedStyle(box);
      const lines = Number(style.getPropertyValue("--excerpt-lines"));
      // Changing the excerpt changes the paragraph height. Measure again
      // only if the available width, line count or font has changed.
      const dimensions = [width, lines, style.fontSize, style.lineHeight].join("/");
      if (measured === dimensions) return;
      measured = dimensions;
      if (!lines) return setCut(0);
      const height = Math.ceil(parseFloat(style.lineHeight) * lines);
      // Only measure the current, authorized text. Don't leave a hidden
      // copy of the full caption mounted in the feed.
      const probe = box.cloneNode(false) as HTMLParagraphElement;
      probe.style.cssText = `position:fixed;visibility:hidden;width:${width}px`;
      box.after(probe);
      try {
        setCut(fitExcerpt(caption, candidate => {
          probe.textContent = candidate;
          return probe.offsetHeight <= height;
        }));
      } finally {
        probe.remove();
      }
    }
    function fontLoaded() {
      measured = "";
      measure();
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    window.addEventListener("resize", measure);
    document.fonts.addEventListener("loadingdone", fontLoaded);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      document.fonts.removeEventListener("loadingdone", fontLoaded);
    };
  }, [caption]);

  const excerpt = cut === null ? caption : cut ? caption.replace(/\s+/gu, " ").trim().slice(0, cut) + "…" : "";
  return { paragraph, excerpt, clipped: cut !== null };
}

function Caption({ post, active, expired }: { post: FeedPost; active: boolean; expired: boolean }) {
  const { account } = useAuth();
  const { profile, location } = post;
  const caption = postHeadline(post);
  const { paragraph, excerpt, clipped } = useExcerpt(caption);
  return (
    <div className={styles.caption}>
      <div className={styles.author}>
        <a href={creatorUrl(profile)}>
          <Avatar profile={profile} size={43} />
          <div>
            <strong>{profile.displayName}</strong>
            <span>@{profile.username}</span>
          </div>
        </a>
        {!post.locked && <Follow creator={profile} />}
      </div>
      {caption && <p dir="auto" ref={paragraph}>{excerpt}</p>}
      <div className={styles.meta}>
        {location ? (
          <>
            <MapPin size={14} />{location}
            <i />
            <Link href={"/explore/?topic=" + profile.topic}>{profile.topic}</Link>
          </>
        ) : (
          <>
            {post.visibility === "MEMBERS" ? <><Crown size={15} />Members only<i /></>
              : post.visibility === "FOLLOWERS" && <><UsersRound size={15} />Followers only<i /></>}
            <time dateTime={post.createdAt}>{new Date(post.createdAt).toLocaleDateString("en", { month: "short", day: "numeric" })}</time>
          </>
        )}
        {/* Native dialogs escape inert frames. Unmount on changes of audience or active post. */}
        {caption && <CaptionReader
          key={JSON.stringify([post.postId, account?.userId, post.visibility, post.locked, active, expired])}
          caption={caption} clipped={clipped} preview={Boolean(post.locked)} />}
      </div>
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
        <Caption post={restricted || post.checkFollowerAccess ? previewOnly(post) : post} active={active} expired={awaitingMedia} />
        {!restricted && <ActionRail profile={post.profile} post={post} active={active} />}
        {active && <UpNext posts={next} step={step} />}
      </div>
    </article>
  );
}
