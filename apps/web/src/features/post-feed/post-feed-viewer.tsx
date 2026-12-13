"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { skipToken, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { activePostRefreshOptions, isMediaExpired } from "@/features/profile/media-refresh";
import { ScrollSnapFeed } from "@/features/feed/scroll-snap-feed";
import {
  isAuthSessionReady,
  useAuth,
} from "@/features/auth/auth-provider";
import {
  deletePost,
  fetchPostDetail,
  setPostLike,
  postDetailQueryKey,
  postDetailQueryRoot,
} from "@/features/profile/profile-post-api";
import { profileQueryKey } from "@/features/profile/profile-api";
import { PostFeedItem, type DeleteMode } from "./post-feed-item";
import {
  PostMediaVideoManager,
  type ActiveVideo,
} from "./post-media-video-manager";
import styles from "./post-feed.module.css";
import type {
  ProfilePostDetail,
  ProfilePostSummary,
} from "@/features/profile/profile-data";

type PostFeedViewerProps = {
  initialPostId: string;
  onActivePostChange: (post: PostFeedPost) => void;
  onClose: () => void;
  onPostDeleted: (postId: string) => void;
  posts: PostFeedPost[];
};

export type PostFeedPost = ProfilePostSummary & {
  username: string;
};

function postDetailQuery({ username, postId }: PostFeedPost) {
  return {
    queryKey: postDetailQueryKey(username, postId),
    queryFn: () => fetchPostDetail(username, postId),
  };
}

export function PostFeedViewer({
  initialPostId,
  onActivePostChange,
  onClose,
  onPostDeleted,
  posts,
}: PostFeedViewerProps) {
  const auth = useAuth();
  const queryClient = useQueryClient();
  const isAccountReady = isAuthSessionReady(auth.session);
  const currentProfileId = isAccountReady ? auth.account?.profileId : undefined;
  const [activePostId, setActivePostId] = useState(initialPostId);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isImageCover, setIsImageCover] = useState(false);
  const activeIndex = useMemo(
    () => posts.findIndex((post) => post.postId === activePostId),
    [activePostId, posts]
  );
  const activePost = posts[activeIndex];
  const activePostDetailQuery = useQuery({
    ...activePostRefreshOptions,
    enabled: isAccountReady && Boolean(activePost),
    ...(activePost
      ? postDetailQuery(activePost)
      : { queryKey: postDetailQueryRoot, queryFn: skipToken }),
  });
  const activePostDetail = activePostDetailQuery.data ?? null;

  // Observe just the adjacent rows so a refreshed preview can paint before
  // the swipe. Ordinary images already have a usable URL in the summary.
  const neighbors = [posts[activeIndex - 1], posts[activeIndex + 1]].filter(Boolean);
  const adjacent = useQueries({
    queries: neighbors.map(post => ({
      ...postDetailQuery(post),
      enabled: isAccountReady && (
        post.thumbnail?.type === "VIDEO" ||
        !post.thumbnail?.url ||
        isMediaExpired(post.thumbnail.url)
      ),
      refetchOnMount: activePostRefreshOptions.refetchOnMount,
    })),
  });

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
              ...postDetailQuery(activePost),
              staleTime: 0,
            });
            const item = detail.media.find(item => item.mediaId === video.mediaId);
            const url = item?.sources?.hls?.url;
            if (detail.postId !== activePost.postId || !url) throw new Error("Video unavailable");
            return url;
          },
        }
      : null,
    [activePost, hlsUrl, queryClient, video]
  );
  const like = useMutation({
    mutationFn: ({ username, postId, liked }: { username: string; postId: string; liked: boolean }) =>
      setPostLike(username, postId, liked),
    onSuccess: (result, { username, postId }) => {
      queryClient.setQueryData<ProfilePostDetail>(
        postDetailQueryKey(username, postId),
        current => current && { ...current, ...result }
      );
      void queryClient.invalidateQueries({ queryKey: profileQueryKey(username) });
    },
    onError: (_, { username, postId }) => {
      void queryClient.invalidateQueries({ queryKey: postDetailQueryKey(username, postId) });
    }
  });
  const postError = deleteError ??
    (like.isError && like.variables.postId === activePostId ? "Couldn’t update your like. Try again." :
      activePostDetailQuery.isError ? "Couldn’t load this post." : null);
  const { isPending: isDeletingPost, mutate: mutateDeletePost } = useMutation({
    mutationFn: ({
      deleteMode,
      post,
      username,
    }: {
      deleteMode?: DeleteMode;
      post: ProfilePostDetail;
      username: string;
    }) => deletePost({ deleteMode, post, username }),
    onSuccess: (_data, { post, username }) => {
      void queryClient.invalidateQueries({ queryKey: profileQueryKey(username) });
      queryClient.removeQueries({
        queryKey: postDetailQueryKey(username, post.postId),
      });

      onPostDeleted(post.postId);
    },
    onError: (error) => {
      setDeleteError(
        error instanceof Error ? error.message : "Could not delete post."
      );
    },
  });
  const handleToggleImageFit = useCallback(() => {
    setIsImageCover((currentValue) => !currentValue);
  }, []);

  function handleActivePostChange(post: PostFeedPost) {
    retriedImage.current = false;
    setActivePostId(post.postId);
    setDeleteError(null);
    onActivePostChange(post);
  }

  const handleDeletePost = useCallback(
    (
      username: string,
      detailPost: ProfilePostDetail,
      deleteMode: DeleteMode = "soft"
    ) => {
      if (!isAccountReady || auth.account?.profileId !== detailPost.profileId) {
        return;
      }

      const question = deleteMode === "force"
        ? "Permanently delete this post and its media? This cannot be undone."
        : "Remove this post from your profile?";
      if (!window.confirm(question)) return;
      setDeleteError(null);
      mutateDeletePost({
        deleteMode,
        post: detailPost,
        username,
      });
    },
    [auth.account?.profileId, isAccountReady, mutateDeletePost]
  );

  function renderFeedPost(post: PostFeedPost, isActive: boolean) {
    const detailPost = isActive
      ? activePostDetail
      : adjacent[neighbors.indexOf(post)]?.data;
    const resolvedPost = detailPost ?? post;
    const canManagePost =
      detailPost && currentProfileId === detailPost.profileId;
    const pending = like.isPending && like.variables.postId === post.postId;
    const isLiked = pending ? like.variables.liked : Boolean(detailPost?.liked);
    const likeCount = resolvedPost.likeCount + (pending && isLiked !== detailPost?.liked ? (isLiked ? 1 : -1) : 0);

    return (
      <PostFeedItem
        canManagePost={Boolean(canManagePost)}
        isImageCover={isImageCover}
        isDeletingPost={isDeletingPost}
        isActive={isActive}
        isLiked={isLiked}
        likeCount={likeCount}
        username={post.username}
        onDelete={handleDeletePost}
        onImageError={isActive && detailPost ? retryActiveImage : undefined}
        onToggleImageFit={handleToggleImageFit}
        likeDisabled={!detailPost || like.isPending}
        onLike={(username, postId) => like.mutate({ username, postId, liked: !isLiked })}
        thumbnail={post.thumbnail}
        post={resolvedPost}
        postError={isActive ? postError : null}
      />
    );
  }

  if (!activePost) return null;

  return (
    <main aria-label="Feed" className={styles.viewer}>
      <PostMediaVideoManager
        activeVideo={activeVideo}
        isImageCover={isImageCover}
      >
        <ScrollSnapFeed
          activeIndex={activeIndex}
          ariaLabel="Post feed"
          items={posts}
          onActiveItemChange={handleActivePostChange}
          renderItem={renderFeedPost}
        />
      </PostMediaVideoManager>
      <button
        aria-label="Close post"
        className={styles.closeButton}
        onClick={onClose}
        type="button"
      >
        ×
      </button>
    </main>
  );
}
