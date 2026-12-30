import { Crown, Heart, Images, LockKeyhole, Play } from "lucide-react";
import Image from "next/image";
import { memo, useCallback, useState } from "react";
import { observeThumbnail } from "@/features/profile/observe-thumbnail";
import { isMediaExpired } from "@/features/profile/media-refresh";
import { postHeadline, type ProfilePostSummary } from "@/features/profile/profile-data";
import styles from "./page.module.css";

type Props = {
  post: ProfilePostSummary;
  username: string;
  preview: "current" | "hidden" | "renew";
  renew: (id: string) => Promise<string | undefined>;
};

const dateFormat = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

export const PostThumbnail = memo(function PostThumbnail({ post, username, renew, preview }: Props) {
  const locked = post.locked || post.checkFollowerAccess;
  const restricted = locked || (preview !== "current" && post.visibility !== "PUBLIC");
  const observeExpired = useCallback((tile: HTMLSpanElement | null) => {
    if (tile) return observeThumbnail(tile, () => void renew(post.postId));
  }, [post.postId, renew]);
  const audience = post.visibility === "MEMBERS" ? "Members only"
    : post.visibility === "FOLLOWERS" ? "Followers only" : locked ? "Sign in" : "Open post";
  const video = post.thumbnail?.type === "VIDEO";
  const createdAt = new Date(post.createdAt);
  const date = Number.isNaN(createdAt.getTime()) ? "" : dateFormat.format(createdAt);
  const headline = postHeadline(restricted ? { ...post, locked: true } : post);
  const label = restricted ? [audience, headline, date].filter(Boolean).join(" · ")
    : headline || (video ? "Play video" : "Open post");

  return (
    <a
      aria-label={label}
      className={styles.post}
      href={`/profiles/${encodeURIComponent(username)}/posts/${encodeURIComponent(post.postId)}/`}
    >
      <span className={styles.art} ref={!locked && preview === "renew" ? observeExpired : undefined}>
        {restricted ? (
          <span className={styles.locked} data-audience={post.visibility}>
            <LockKeyhole size={24} aria-hidden />
            {audience}
          </span>
        ) : preview !== "current" ? (
          <span className={styles.previewFallback}>Open post</span>
        ) : (
          <>
            <PreviewImage postId={post.postId} original={post.thumbnail?.url} renew={renew} />
            <span className={styles.meta} aria-hidden>
              {post.visibility === "MEMBERS" && <Crown size={18} className={styles.crown} />}
              {video ? <Play size={17} fill="currentColor" /> : post.mediaCount > 1 && <Images size={18} />}
            </span>
          </>
        )}
      </span>
      <span className={styles.credit}>
        <time dateTime={post.createdAt}>{date}</time>
        {!restricted && <span><Heart size={14} aria-hidden /> {post.likeCount.toLocaleString("en")}</span>}
      </span>
      {headline && <span className={styles.caption} dir="auto">{headline}</span>}
    </a>
  );
});

type Preview = "waiting" | "original" | { rejected: string; loading: boolean };

function PreviewImage({ postId, original, renew }: {
  postId: string;
  original?: string;
  renew: Props["renew"];
}) {
  const [preview, setPreview] = useState<Preview>("waiting");

  const observe = useCallback((tile: HTMLSpanElement | null) => {
    if (!tile) return;
    return observeThumbnail(tile, () => {
      if (!isMediaExpired(original)) setPreview("original");
    });
  }, [original]);

  if (!original) return <span className={styles.previewFallback}>Open post</span>;
  if (preview === "waiting") {
    return <span className={styles.previewFallback} ref={observe} />;
  }
  if (typeof preview === "object" && preview.rejected === original) {
    return preview.loading
      ? <span role="status" aria-label="Loading preview" className={styles.previewLoading} />
      : <span className={styles.previewFallback}>Open post</span>;
  }

  // The grid observer already deferred this request until the tile was visible.
  return (
    <Image
      fill
      unoptimized
      loading="eager"
      alt=""
      className={styles.postImage}
      src={original}
      onError={async () => {
        // Renew one failed image once. Read the replacement only from the
        // authorized query, so the grid always tracks its actual expiry.
        setPreview({ rejected: original, loading: preview === "original" });
        if (preview !== "original") return;
        await renew(postId);
        setPreview(current => typeof current === "object" && current.rejected === original
          ? { ...current, loading: false } : current);
      }}
    />
  );
}
