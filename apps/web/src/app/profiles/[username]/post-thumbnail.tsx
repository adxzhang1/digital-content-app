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
  renew: (id: string) => Promise<string | undefined>;
};

const dateFormat = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

export const PostThumbnail = memo(function PostThumbnail({ post, username, renew }: Props) {
  const audience = post.visibility === "MEMBERS" ? "Members only"
    : post.visibility === "FOLLOWERS" ? "Followers only" : "Sign in";
  const video = post.thumbnail?.type === "VIDEO";
  const createdAt = new Date(post.createdAt);
  const date = Number.isNaN(createdAt.getTime()) ? "" : dateFormat.format(createdAt);
  const headline = postHeadline(post);
  const label = post.locked ? [audience, headline, date].filter(Boolean).join(" · ")
    : headline || (video ? "Play video" : "Open post");

  return (
    <a
      aria-label={label}
      className={styles.post}
      href={`/profiles/${encodeURIComponent(username)}/posts/${encodeURIComponent(post.postId)}/`}
    >
      <span className={styles.art}>
        {post.locked ? (
          <span className={styles.locked} data-audience={post.visibility}>
            <LockKeyhole size={24} aria-hidden />
            {audience}
          </span>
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
        {!post.locked && <span><Heart size={14} aria-hidden /> {post.likeCount.toLocaleString("en")}</span>}
      </span>
      {headline && <span className={styles.caption} dir="auto">{headline}</span>}
    </a>
  );
});

type Preview = "waiting" | "original" | "loading" | "failed" | { renewedUrl: string };

function PreviewImage({ postId, original, renew }: {
  postId: string;
  original?: string;
  renew: Props["renew"];
}) {
  const [preview, setPreview] = useState<Preview>("waiting");

  const refresh = useCallback(async () => {
    setPreview("loading");
    const renewedUrl = await renew(postId);
    setPreview(renewedUrl ? { renewedUrl } : "failed");
  }, [postId, renew]);

  const observe = useCallback((tile: HTMLSpanElement | null) => {
    if (!tile) return;
    return observeThumbnail(tile, () => {
      if (isMediaExpired(original)) void refresh();
      else setPreview("original");
    });
  }, [refresh, original]);

  if (!original || preview === "failed") return <span className={styles.previewFallback}>Open post</span>;
  if (preview === "waiting") {
    return <span className={styles.previewFallback} ref={observe} />;
  }
  if (preview === "loading") {
    return <span role="status" aria-label="Loading preview" className={styles.previewLoading} />;
  }

  return (
    <Image
      fill
      unoptimized
      alt=""
      className={styles.postImage}
      src={preview === "original" ? original : preview.renewedUrl}
      onError={preview === "original" ? refresh : () => setPreview("failed")}
    />
  );
}
