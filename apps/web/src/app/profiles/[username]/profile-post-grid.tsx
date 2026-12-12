"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  isAuthSessionLoading,
  isAuthSessionReady,
  useAuth,
} from "@/features/auth/auth-provider";
import { signInLink } from "@/features/auth/flow";
import styles from "./page.module.css";
import {
  fetchProfilePosts,
  profilePostsQueryKey,
} from "@/features/profile/profile-post-api";
import { useThumbnailRefresh } from "@/features/profile/use-thumbnail-refresh";
import { PostThumbnail } from "./post-thumbnail";

type ProfilePostGridProps = {
  username: string;
};

export function ProfilePostGrid({ username }: ProfilePostGridProps) {
  const auth = useAuth();
  const isAccountReady = isAuthSessionReady(auth.session);
  const isAccountPending = isAuthSessionLoading(auth.session);
  const renew = useThumbnailRefresh(username);
  const postsQuery = useQuery({
    refetchOnMount: (query) => query.state.isInvalidated,
    refetchOnReconnect: false,
    enabled: isAccountReady,
    queryKey: profilePostsQueryKey(username),
    queryFn: () => fetchProfilePosts(username),
  });
  const posts = postsQuery.data ?? [];

  const showPostsLoading =
    isAccountPending || (isAccountReady && postsQuery.isPending);
  const needsAccount = !isAccountReady;
  const postsError =
    postsQuery.error instanceof Error ? postsQuery.error.message : "";
  const postsMessage = needsAccount ? "Sign in to view posts" : postsError;
  return (
    <>
      {showPostsLoading ? (
        <div
          aria-label="Loading posts"
          className={styles.loadingPosts}
          role="status"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="9" />
          </svg>
        </div>
      ) : postsMessage ? (
        <div className={styles.locked}>
          {needsAccount ? (
            <Link
              className={styles.authLink}
              href={signInLink("/profiles/" + username)}
            >
              {auth.firebaseUser ? "Continue to account" : postsMessage}
            </Link>
          ) : (
            <>
              <p role="alert">Could not load posts.</p>
              <button
                type="button"
                className={styles.authLink}
                onClick={() => void postsQuery.refetch()}
              >
                Try again
              </button>
            </>
          )}
        </div>
      ) : null}

      {!showPostsLoading && !postsMessage && posts.length === 0 ? (
        <p className={styles.empty}>No posts yet.</p>
      ) : null}

      {!postsMessage ? (
        <div className={styles.grid}>
          {posts.map((post) => (
            <PostThumbnail
              key={post.postId}
              post={post}
              username={username}
              renew={renew}
            />
          ))}
        </div>
      ) : null}
    </>
  );
}
