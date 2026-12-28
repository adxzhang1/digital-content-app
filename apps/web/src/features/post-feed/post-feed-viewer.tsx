"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { skipToken, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useRouter } from "next/navigation";
import { revokePostAccess } from "@/features/profile/post-cache";
import { insightsKey } from "@/features/create-post/create-post-api";
import { activePostRefreshOptions, isMediaExpired, mediaExpiresAt } from "@/features/profile/media-refresh";
import { useNextMediaExpiry } from "@/features/profile/use-media-expiry";
import { ScrollSnapFeed } from "@/features/feed/scroll-snap-feed";
import { useAuth } from "@/features/auth/auth-provider";
import {
  deletePost,
  detailOptions,
  postDetailQueryKey,
  postDetailQueryRoot,
  profilePostsQueryKey,
} from "@/features/profile/profile-post-api";
import { profileQueryKey } from "@/features/profile/profile-api";
import type { ProfilePostDetail, ProfilePostSummary } from "@/features/profile/profile-data";
import { PostFeedItem, type DeleteMode } from "./post-feed-item";
import { PostMediaVideoManager, type ActiveVideo } from "./post-media-video-manager";
import { previewQueries, previewWindow } from "./preview-window";
import styles from "./post-feed.module.css";

type PostFeedViewerProps = {
  initialPostId: string;
  onActivePostChange: (post: PostFeedPost) => void;
  onClose: () => void;
  onPostDeleted: (postId: string) => void;
  posts: PostFeedPost[];
  loadMore?: () => void;
};

export type PostFeedPost = ProfilePostSummary & { username: string };

export function PostFeedViewer({
  initialPostId,
  onActivePostChange,
  onClose,
  onPostDeleted,
  posts,
  loadMore,
}: PostFeedViewerProps) {
  const { account } = useAuth();
  const router = useRouter();
  const userId = account?.userId;
  const queryClient = useQueryClient();
  const [activePostId, setActivePostId] = useState(initialPostId);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isImageCover, setIsImageCover] = useState(false);
  const activeIndex = useMemo(() => {
    const index = posts.findIndex(post => post.postId === activePostId);
    return index >= 0 ? index : posts.findIndex(post => post.postId === initialPostId);
  }, [activePostId, initialPostId, posts]);
  const activePost = posts[activeIndex];
  const activePostDetailQuery = useQuery({
    ...activePostRefreshOptions,
    enabled: Boolean(activePost && (!activePost.locked || activePost.checkFollowerAccess)),
    ...(activePost
      ? detailOptions(activePost.username, activePost.postId, userId)
      : { queryKey: postDetailQueryRoot, queryFn: skipToken }),
  });
  const prefetchedAt = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!loadMore || !activePost || posts.length - activeIndex > 4) return;
    if (prefetchedAt.current === activePost.postId) return;
    prefetchedAt.current = activePost.postId;
    loadMore();
  }, [activeIndex, activePost, posts.length, loadMore]);

  // Plan previews on navigation. Expiry of the active row must not start
  // background detail requests for every visible neighbor.
  const neighbors = useMemo(() => previewQueries(posts, activeIndex, isMediaExpired), [posts, activeIndex]);
  const adjacent = useQueries({
    queries: neighbors.map(({ post, fetchDetail }) => ({
      ...detailOptions(post.username, post.postId, userId),
      enabled: fetchDetail,
      refetchOnMount: activePostRefreshOptions.refetchOnMount,
    })),
  });
  function previewDetail(post: PostFeedPost) {
    return adjacent[neighbors.findIndex(entry => entry.post === post)]?.data;
  }

  // Keep the query mounted for recovery, but never fall back to the summary
  // or keep playing its video while an expired grant is being renewed.
  const previews = posts.slice(Math.max(0, activeIndex - previewWindow.behind), activeIndex + previewWindow.ahead + 1)
    .filter(post => post !== activePost && !post.locked)
    .map(post => mediaExpiresAt(previewDetail(post) ?? post));
  const deadline = mediaExpiresAt(activePost?.locked ? undefined : activePostDetailQuery.data ?? activePost);
  const nextDeadline = useNextMediaExpiry(deadline, previews);
  const expired = deadline < nextDeadline;
  const activePostDetail = expired || activePost?.locked || activePostDetailQuery.data?.checkFollowerAccess ||
    activePostDetailQuery.isError ? null : activePostDetailQuery.data;

  const retriedImage = useRef(false);
  const { refetch } = activePostDetailQuery;
  const retryActiveImage = useCallback(() => {
    if (retriedImage.current) return;
    retriedImage.current = true;
    void refetch({ cancelRefetch: false });
  }, [refetch]);

  const video = activePostDetail?.media.length === 1 ? activePostDetail.media[0] : null;
  const hlsUrl = video?.sources?.hls?.url;
  const activeVideo = useMemo<ActiveVideo | null>(() =>
    activePost && video?.type === "VIDEO" && hlsUrl
      ? {
          hlsUrl,
          mediaItemId: video.mediaId,
          postId: activePost.postId,
          // Pin renewal to this post, even if the viewer scrolls mid-request.
          renew: async () => {
            const detail = await queryClient.fetchQuery({
              ...detailOptions(activePost.username, activePost.postId, userId),
              staleTime: 0,
            });
            const item = detail.media.find(item => item.mediaId === video.mediaId);
            const url = item?.sources?.hls?.url;
            if (detail.postId !== activePost.postId || !url) throw new Error("Video unavailable");
            return url;
          },
        }
      : null,
    [activePost, hlsUrl, queryClient, video, userId],
  );

  const { isPending: isDeletingPost, mutate: mutateDeletePost } = useMutation({
    mutationFn: deletePost,
    onSuccess: ({ incomplete }, { post, username }) => {
      revokePostAccess(queryClient, username, userId, { kind: "deleted", postId: post.postId });
      queryClient.removeQueries({ queryKey: insightsKey(post.profileId), type: "inactive" });
      void queryClient.invalidateQueries({ queryKey: profileQueryKey(username) });
      void queryClient.invalidateQueries({ queryKey: profilePostsQueryKey(username) });
      queryClient.removeQueries({ queryKey: postDetailQueryKey(username, post.postId) });
      if (incomplete) router.replace("/me/");
      else onPostDeleted(post.postId);
    },
    onError: (error) => setDeleteError(error.message || "Could not delete post."),
  });

  const handleToggleImageFit = useCallback(() => setIsImageCover(value => !value), []);

  function handleActivePostChange(post: PostFeedPost) {
    retriedImage.current = false;
    setActivePostId(post.postId);
    setDeleteError(null);
    onActivePostChange(post);
  }

  const handleDeletePost = useCallback(
    (username: string, post: ProfilePostDetail, deleteMode: DeleteMode = "soft") => {
      if (account?.profileId !== post.profileId) return;

      const question = deleteMode === "force"
        ? "Permanently delete this post and its media? This cannot be undone."
        : "Remove this post from your profile?";
      if (!window.confirm(question)) return;
      setDeleteError(null);
      mutateDeletePost({ deleteMode, post: { postId: post.postId, profileId: post.profileId }, username });
    },
    [account?.profileId, mutateDeletePost],
  );

  function renderFeedPost(post: PostFeedPost, isActive: boolean) {
    if (isActive && expired) {
      return (
        <div className={styles.locked}>
          <p role="status">{activePostDetailQuery.isFetching ? "Checking post access…" : "Couldn’t refresh this post."}</p>
          <button type="button" onClick={() => void refetch()}>Try again</button>
        </div>
      );
    }
    const detail = isActive ? activePostDetail : previewDetail(post);
    if (!isActive && mediaExpiresAt(detail ?? post) < nextDeadline) return null;

    return (
      <PostFeedItem
        canManagePost={account?.profileId === post.profileId}
        isImageCover={isImageCover}
        isDeletingPost={isDeletingPost}
        isActive={isActive}
        username={post.username}
        onDelete={handleDeletePost}
        onImageError={isActive && detail ? retryActiveImage : undefined}
        onToggleImageFit={handleToggleImageFit}
        thumbnail={post.thumbnail}
        post={detail ?? post}
        postError={isActive ? deleteError : null}
        retry={isActive && activePostDetailQuery.isError ? () => void refetch() : undefined}
      />
    );
  }

  if (!activePost) return null;

  return (
    <main aria-label="Post viewer" className={styles.viewer}>
      <PostMediaVideoManager activeVideo={activeVideo} isImageCover={isImageCover}>
        <ScrollSnapFeed
          activeIndex={activeIndex}
          ariaLabel="Post feed"
          items={posts}
          renderWindow={previewWindow}
          onActiveItemChange={handleActivePostChange}
          renderItem={renderFeedPost}
        />
      </PostMediaVideoManager>
      <button aria-label="Close post" className={styles.closeButton} onClick={onClose} type="button">
        <X aria-hidden size={22} />
      </button>
    </main>
  );
}
