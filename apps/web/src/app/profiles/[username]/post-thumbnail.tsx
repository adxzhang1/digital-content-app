import Link from "next/link";
import { memo, useCallback, useState } from "react";
import { observeThumbnail } from "@/features/profile/observe-thumbnail";
import { isMediaExpired } from "@/features/profile/media-refresh";
import type { ProfilePostSummary } from "@/features/profile/profile-data";
import styles from "./page.module.css";

type Props = {
  post: ProfilePostSummary;
  username: string;
  renew: (id: string) => Promise<string | undefined>;
};

export const PostThumbnail = memo(function PostThumbnail({ post, username, renew }: Props) {
  return (
    <Link
      aria-label={post.caption || "Open post"}
      className={styles.post}
      href={`/profiles/${encodeURIComponent(username)}/posts/${encodeURIComponent(post.postId)}`}
      prefetch={false}
      scroll={false}
    >
      <PreviewImage postId={post.postId} original={post.thumbnail?.url} renew={renew} />
    </Link>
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
    <img
      alt=""
      className={styles.postImage}
      src={preview === "original" ? original : preview.renewedUrl}
      onError={preview === "original" ? refresh : () => setPreview("failed")}
    />
  );
}
