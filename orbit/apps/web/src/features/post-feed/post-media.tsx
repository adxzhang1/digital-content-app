import { isMediaExpired } from "@/features/profile/media-refresh";
import { memo, useMemo } from "react";
import { MediaLoading, PostMediaImageLayer } from "./post-media-image-layer";
import { VideoHost } from "./post-media-video-manager";
import type {
  ProfilePostDetail,
  ProfilePostSummary,
} from "@/features/profile/profile-data";

type PostMediaProps = {
  thumbnail: ProfilePostSummary["thumbnail"];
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
  thumbnail,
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
        preview: thumbnail?.mediaId === item.mediaId && !isMediaExpired(thumbnail.url)
          ? thumbnail.url
          : undefined,
      })),
    [post, thumbnail]
  );

  if (mediaItems.length === 0) {
    return <MediaLoading />;
  }

  // Keep the preview in the same React subtree as details arrive and the
  // shared player moves. In particular, mount a carousel even for its preview.
  return (
    <>
      <PostMediaImageLayer
        carousel={post.mediaCount > 1 || mediaItems.length > 1}
        isImageCover={isImageCover}
        mediaItems={mediaItems}
        preload={isActive}
      />
      {isActive && mediaItems[0].type === "VIDEO" && (
        <VideoHost postId={post.postId} />
      )}
    </>
  );
});
