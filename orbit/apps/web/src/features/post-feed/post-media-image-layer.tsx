import { memo, useState } from "react";
import { ScrollSnapCarousel } from "@/features/feed/scroll-snap-carousel";
import { imageSources } from "./image-sources";
import styles from "./post-feed.module.css";

type PostMediaImageItem = {
  id: string;
  preview?: string;
  url?: string;
};

export function MediaLoading() {
  return (
    <div
      className={styles.mediaLoading}
      role="status"
      aria-label="Loading media"
    />
  );
}

function PostMediaImage({
  isImageCover,
  preload,
  preview,
  url,
}: {
  isImageCover: boolean;
  preload: boolean;
  preview?: string;
  url?: string;
}) {
  // A returning row can have cached details but only the grid URL in the
  // browser cache. Start from that preview even when details arrived first.
  const [visible, setVisible] = useState(preview);
  const sources = imageSources(visible, url);
  const [decoded, setDecoded] = useState<string>();
  const [failed, setFailed] = useState<string>();

  const mediaClassName = isImageCover
    ? `${styles.mediaElement} ${styles.mediaElementCover}`
    : styles.mediaElement;

  return (
    <>
      {!decoded &&
        (failed && failed === sources[0] ? (
          <p className={styles.videoError} role="alert">
            Preview unavailable
          </p>
        ) : (
          <MediaLoading />
        ))}
      {sources.map((src, index) => (
        // Direct CloudFront URLs are pre-sized by the worker. Keep both DOM
        // images mounted until the full-size candidate has decoded.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={src}
          alt=""
          className={mediaClassName}
          decoding="async"
          draggable={false}
          fetchPriority={preload ? "high" : "auto"}
          loading="eager"
          src={src}
          style={
            index ? { position: "absolute", inset: 0, opacity: 0 } : undefined
          }
          onLoad={async (event) => {
            const image = event.currentTarget;
            try {
              await image.decode();
            } catch {
              if (!image.naturalWidth) return;
            }
            // A fast reversal may have removed this candidate while decoding.
            if (image.isConnected) {
              setVisible(src);
              setDecoded(src);
            }
          }}
          onError={() => {
            setFailed(src);
            if (src === decoded) setDecoded(undefined);
            if (src === visible) setVisible(undefined);
          }}
        />
      ))}
    </>
  );
}

export const PostMediaImageLayer = memo(function PostMediaImageLayer({
  carousel,
  isImageCover,
  mediaItems,
  preload,
}: {
  isImageCover: boolean;
  mediaItems: PostMediaImageItem[];
  preload: boolean;
  carousel: boolean;
}) {
  function renderImage(item: PostMediaImageItem, isActive: boolean) {
    return (
      <PostMediaImage
        key={item.id}
        isImageCover={isImageCover}
        preload={preload && isActive}
        preview={item.preview}
        url={item.url}
      />
    );
  }

  return carousel
    ? <ScrollSnapCarousel items={mediaItems} renderItem={renderImage} />
    : renderImage(mediaItems[0], true);
});
