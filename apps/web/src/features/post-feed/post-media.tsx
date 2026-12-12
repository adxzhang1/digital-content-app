import { isMediaExpired } from "@/features/profile/media-refresh";
import { useMemo } from "react";
import { PostMediaImageLayer } from "./post-media-image-layer";
import { usePostMediaVideo, VideoHost } from "./post-media-video-manager";
import type {
  ProfilePostDetail,
  ProfilePostSummary,
} from "@/features/profile/profile-data";

type PostMediaProps = {
  isActive: boolean;
  isImageCover: boolean;
  post: ProfilePostDetail | ProfilePostSummary;
};

const getPostMediaItems = (
  post: PostMediaProps["post"]
) => {
  if ("media" in post) {
    // The detail response carries the renewed URLs, including video posters.
    return [...post.media]
      .filter((item) => item.url || item.sources?.hls?.url)
      .sort((left, right) => left.position - right.position);
  }

  const thumbnail = post.thumbnail;
  return thumbnail?.url && !isMediaExpired(thumbnail.url) ? [thumbnail] : [];
};

export function PostMedia({
  isActive,
  isImageCover,
  post,
}: PostMediaProps) {
  const { readyVideoItemId } = usePostMediaVideo();
  const mediaItems = useMemo(
    () =>
      getPostMediaItems(post).map((item) => ({
        id: item.mediaId,
        type: item.type,
        url: item.url,
      })),
    [post]
  );

  if (mediaItems.length === 0) {
    return null;
  }

  const mediaItem = mediaItems[0];
  const hiddenMediaItemId =
    isActive && readyVideoItemId === mediaItem.id && mediaItem.type === "VIDEO"
      ? mediaItem.id
      : undefined;

  return (
    <>
      <PostMediaImageLayer
        hiddenMediaItemId={hiddenMediaItemId}
        isImageCover={isImageCover}
        mediaItems={mediaItems}
        preload={isActive}
      />
      <VideoHost postId={post.postId} />
    </>
  );
}
