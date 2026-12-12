import { isMediaExpired } from "@/features/profile/media-refresh";
import { memo, useMemo } from "react";
import { PostMediaImageLayer } from "./post-media-image-layer";
import { VideoHost } from "./post-media-video-manager";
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

export const PostMedia = memo(function PostMedia({
  isActive,
  isImageCover,
  post,
}: PostMediaProps) {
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

  const images = (
    <PostMediaImageLayer
      isImageCover={isImageCover}
      mediaItems={mediaItems}
      preload={isActive}
    />
  );

  if (!isActive || mediaItems.length !== 1 || mediaItems[0].type !== "VIDEO") {
    return images;
  }

  return (
    <VideoHost postId={post.postId} mediaItemId={mediaItems[0].id}>
      {images}
    </VideoHost>
  );
});
