import { memo, useCallback } from "react";
import { ScrollSnapCarousel } from "@/features/feed/scroll-snap-carousel";
import styles from "./post-feed.module.css";

type PostMediaImageItem = {
  id: string;
  url?: string;
};

function PostMediaImage({
  isImageCover,
  preload,
  url,
}: {
  isImageCover: boolean;
  preload: boolean;
  url?: string;
}) {
  if (!url) {
    return null;
  }

  const mediaClassName = isImageCover
    ? `${styles.mediaElement} ${styles.mediaElementCover}`
    : styles.mediaElement;

  return (
    <img
      alt=""
      className={mediaClassName}
      decoding="async"
      draggable={false}
      fetchPriority={preload ? "high" : "auto"}
      loading={preload ? "eager" : "lazy"}
      src={url}
    />
  );
}

const PostMediaImageCarousel = memo(function PostMediaImageCarousel({
  isImageCover,
  mediaItems,
  preload,
}: {
  isImageCover: boolean;
  mediaItems: PostMediaImageItem[];
  preload: boolean;
}) {
  const renderCarouselItem = useCallback(
    (item: PostMediaImageItem, { isPriority }: { isPriority: boolean }) => (
      <PostMediaImage
        isImageCover={isImageCover}
        preload={preload && isPriority}
        url={item.url}
      />
    ),
    [isImageCover, preload],
  );

  return (
    <ScrollSnapCarousel items={mediaItems} renderItem={renderCarouselItem} />
  );
});

export const PostMediaImageLayer = memo(function PostMediaImageLayer({
  isImageCover,
  mediaItems,
  preload,
}: {
  isImageCover: boolean;
  mediaItems: PostMediaImageItem[];
  preload: boolean;
}) {
  if (mediaItems.length === 1) {
    return (
      <PostMediaImage
        isImageCover={isImageCover}
        preload={preload}
        url={mediaItems[0].url}
      />
    );
  }

  return (
    <PostMediaImageCarousel
      isImageCover={isImageCover}
      mediaItems={mediaItems}
      preload={preload}
    />
  );
});
