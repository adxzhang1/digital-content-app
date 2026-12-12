"use client";

import { Modal } from "@/app/modal";
import { useCallback, useEffect, useMemo } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  isAuthSessionLoading,
  isAuthSessionReady,
  useAuth,
} from "@/features/auth/auth-provider";
import { AuthFlow } from "@/app/auth/auth-flow";
import {
  fetchProfilePosts,
  profilePostsQueryKey,
} from "@/features/profile/profile-post-api";
import {
  PostFeedViewer,
  type PostFeedPost,
} from "@/features/post-feed/post-feed-viewer";
import styles from "./post-feed-page.module.css";
import profileStyles from "../../page.module.css";
import type { ProfilePostSummary } from "@/features/profile/profile-data";

type PostFeedPageProps = {
  initialPostId: string;
  username: string;
};

export function PostFeedPage({ initialPostId, username }: PostFeedPageProps) {
  const auth = useAuth();
  const queryClient = useQueryClient();
  const router = useRouter();
  const isAccountReady = isAuthSessionReady(auth.session);
  const isAccountPending = isAuthSessionLoading(auth.session);
  const postsQuery = useQuery({
    refetchOnReconnect: false,
    refetchOnMount: (query) =>
      query.state.data?.some((post) => post.postId === initialPostId)
        ? false
        : "always",
    enabled: isAccountReady,
    queryKey: profilePostsQueryKey(username),
    queryFn: () => fetchProfilePosts(username),
  });
  const posts = postsQuery.data ?? [];
  const feedPosts = useMemo<PostFeedPost[]>(
    () =>
      (postsQuery.data ?? []).map((post) => ({
        ...post,
        username,
      })),
    [postsQuery.data, username],
  );
  const hasInitialPost = posts.some((post) => post.postId === initialPostId);

  const closeFeed = useCallback(() => {
    // Direct links may have no same-origin entry to return to.
    const navigation = (
      window as Window & { navigation?: { canGoBack: boolean } }
    ).navigation;
    if (navigation?.canGoBack) router.back();
    else router.replace("/profiles/" + encodeURIComponent(username));
  }, [router, username]);

  useEffect(() => {
    if (!isAccountReady) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") closeFeed();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isAccountReady, closeFeed]);

  const removePost = useCallback(
    (postId: string) => {
      queryClient.setQueryData<ProfilePostSummary[]>(
        profilePostsQueryKey(username),
        (currentPosts = []) =>
          currentPosts.filter((currentPost) => currentPost.postId !== postId),
      );
      router.replace("/me");
    },
    [queryClient, router, username],
  );

  const handleActivePostChange = useCallback((post: PostFeedPost) => {
    const postPath = `/profiles/${encodeURIComponent(post.username)}/posts/${encodeURIComponent(post.postId)}`;

    if (postPath === `${window.location.pathname}${window.location.search}`) {
      return;
    }

    window.history.replaceState(window.history.state, "", postPath);
  }, []);

  const handleAuthReady = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: profilePostsQueryKey(username),
    });
  }, [queryClient, username]);

  if (
    isAccountPending ||
    (isAccountReady &&
      (postsQuery.isPending || (!hasInitialPost && postsQuery.isFetching)))
  ) {
    return (
      <div className={styles.pageBackdrop}>
        <div className={profileStyles.loadingPosts} role="status">
          <svg aria-hidden="true" viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="9" />
          </svg>
        </div>
      </div>
    );
  }

  if (!isAccountReady) {
    return (
      <Modal title="Sign in to view this post" onClose={closeFeed}>
        <AuthFlow onReady={handleAuthReady} />
      </Modal>
    );
  }

  if (postsQuery.isError || !hasInitialPost) {
    return (
      <div className={styles.pageBackdrop}>
        <div className={styles.unavailable}>
          <p role="alert">
            {postsQuery.isError
              ? "Couldn’t load this post."
              : "This post is unavailable."}
          </p>
          {postsQuery.isError && (
            <button
              className={profileStyles.authLink}
              onClick={() => void postsQuery.refetch()}
            >
              Try again
            </button>
          )}
          <button className={profileStyles.authLink} onClick={closeFeed}>
            Close
          </button>
        </div>
      </div>
    );
  }

  return (
    <PostFeedViewer
      initialPostId={initialPostId}
      onActivePostChange={handleActivePostChange}
      onClose={closeFeed}
      onPostDeleted={removePost}
      posts={feedPosts}
    />
  );
}
