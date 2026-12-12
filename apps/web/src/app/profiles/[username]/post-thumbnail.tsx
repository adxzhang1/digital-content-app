import { memo, useCallback, useState } from "react";
import { isMediaExpired } from "@/features/profile/media-refresh";
import type { ProfilePostSummary } from "@/features/profile/profile-data";
import styles from "./page.module.css";

const waiting = new WeakMap<Element, () => void>();
let observer: IntersectionObserver | undefined;

function observeOnce(tile: Element, load: () => void) {
  observer ??= new IntersectionObserver((entries, observer) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      observer.unobserve(target);
      waiting.get(target)?.();
      waiting.delete(target);
    }
  });
  waiting.set(tile, load);
  observer.observe(tile);
  return () => {
    observer?.unobserve(tile);
    waiting.delete(tile);
  };
}

type Props = {
  post: ProfilePostSummary;
  renew: (post: ProfilePostSummary) => Promise<string | undefined>;
};

type Preview = "waiting" | "original" | "loading" | "failed" | { renewedUrl: string };

export const PostThumbnail = memo(function PostThumbnail({ post, renew }: Props) {
  const [preview, setPreview] = useState<Preview>("waiting");
  const original = post.thumbnail?.url;

  const refresh = useCallback(async () => {
    setPreview("loading");
    const renewedUrl = await renew(post).catch(() => undefined);
    setPreview(renewedUrl ? { renewedUrl } : "failed");
  }, [post, renew]);

  const observe = useCallback((tile: HTMLSpanElement | null) => {
    if (!tile) return;
    return observeOnce(tile, () => {
      if (isMediaExpired(original)) void refresh();
      else setPreview("original");
    });
  }, [refresh, original]);

  if (preview === "waiting") {
    return <span className={styles.previewFallback} ref={observe} />;
  }
  if (preview === "loading") {
    return <span role="status" aria-label="Loading preview" className={styles.previewLoading} />;
  }
  if (!original || preview === "failed") {
    return <span className={styles.previewFallback}>Open post</span>;
  }

  return (
    <img
      alt=""
      className={styles.postImage}
      src={preview === "original" ? original : preview.renewedUrl}
      onError={preview === "original" ? refresh : () => setPreview("failed")}
    />
  );
});
