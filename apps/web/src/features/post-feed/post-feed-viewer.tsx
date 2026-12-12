"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { activePostRefreshOptions } from "@/features/profile/media-refresh";
import { ScrollSnapFeed } from "@/features/feed/scroll-snap-feed";
import {
  isAuthSessionReady,
  useAuth,
} from "@/features/auth/auth-provider";
import {
  deletePost,
  fetchPostDetail,
  likePost,
  postDetailQueryKey,
  postDetailQueryRoot,
} from "@/features/profile/profile-post-api";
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
  const [likedPostIds, setLikedPostIds] = useState<Set<string>>(new Set());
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

  // Warm the signed stream URLs without starting a second player.
  useEffect(() => {
    if (!isAccountReady || activeIndex < 0) return;
    for (const post of [posts[activeIndex - 1], posts[activeIndex + 1]]) {
      if (post?.thumbnail?.type !== "VIDEO") continue;
      void queryClient.prefetchQuery(postDetailQuery(post));
    }
  }, [activeIndex, isAccountReady, posts, queryClient]);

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
  const postError =
    deleteError ??
    (activePostDetailQuery.error instanceof Error
      ? activePostDetailQuery.error.message
      : null);
  const { mutate: mutateLikePost } = useMutation({
    mutationFn: ({
      postId,
      username,
    }: {
      postId: string;
      username: string;
    }) => likePost(username, postId),
    onError: (_error, { postId }) => {
      setLikedPostIds((currentIds) => {
        const nextIds = new Set(currentIds);
        nextIds.delete(postId);
        return nextIds;
      });
    },
  });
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
      setLikedPostIds((currentIds) => {
        const nextIds = new Set(currentIds);
        nextIds.delete(post.postId);
        return nextIds;
      });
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

  const handleLikePost = useCallback(
    (username: string, postId: string) => {
      if (likedPostIds.has(postId)) {
        return;
      }

      setLikedPostIds((currentIds) => new Set(currentIds).add(postId));

      if (!isAccountReady) {
        return;
      }

      mutateLikePost({ postId, username });
    },
    [isAccountReady, likedPostIds, mutateLikePost]
  );
  const handleDeletePost = useCallback(
    (
      username: string,
      detailPost: ProfilePostDetail,
      deleteMode: DeleteMode = "soft"
    ) => {
      if (!isAccountReady || auth.account?.profileId !== detailPost.profileId) {
        return;
      }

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
      : queryClient.getQueryData<ProfilePostDetail>(
          postDetailQueryKey(post.username, post.postId)
        );
    const resolvedPost = detailPost ?? post;
    const canManagePost =
      detailPost && currentProfileId === detailPost.profileId;
    const isLiked = likedPostIds.has(post.postId);
    const likeCount = resolvedPost.likeCount + (isLiked ? 1 : 0);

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
        onLike={handleLikePost}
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
