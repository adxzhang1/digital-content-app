"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  isAuthSessionLoading,
  isAuthSessionReady,
  useAuth,
} from "@/features/auth/auth-provider";
import { AuthFlow } from "../../auth/auth-flow";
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

export function ProfilePostGrid({
  username,
}: ProfilePostGridProps) {
  const auth = useAuth();
  const isAccountReady = isAuthSessionReady(auth.session);
  const isAccountPending = isAuthSessionLoading(auth.session);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const renew = useThumbnailRefresh(username);
  const postsQuery = useQuery({
    refetchOnMount: (query) => query.state.isInvalidated,
    refetchOnReconnect: false,
    enabled: isAccountReady,
    queryKey: profilePostsQueryKey(username),
    queryFn: () => fetchProfilePosts(username),
  });
  const posts = postsQuery.data ?? [];

  const handleAuthReady = useCallback(() => {
    setIsAuthModalOpen(false);
  }, []);

  const showPostsLoading =
    isAccountPending || (isAccountReady && postsQuery.isPending);
  const needsAccount = !isAccountReady;
  const postsError =
    postsQuery.error instanceof Error ? postsQuery.error.message : "";
  const postsMessage = needsAccount ? "Subscribe" : postsError;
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
          <button
            className={styles.authLink}
            onClick={needsAccount ? () => setIsAuthModalOpen(true) : undefined}
            type="button"
          >
            {postsMessage}
          </button>
        </div>
      ) : null}

      {!showPostsLoading && !postsMessage && posts.length === 0 ? (
        <p className={styles.empty}>No posts yet.</p>
      ) : null}

      {!postsMessage ? (
        <div className={styles.grid}>
          {posts.map((post) => (
            <Link
              key={post.postId}
              aria-label={post.caption || "Open post"}
              className={styles.post}
              href={`/profiles/${encodeURIComponent(username)}/posts/${encodeURIComponent(post.postId)}`}
            >
              <PostThumbnail post={post} renew={renew} />
            </Link>
          ))}
        </div>
      ) : null}

      {isAuthModalOpen ? (
        <div
          aria-label="Log in"
          aria-modal="true"
          className={styles.authModalBackdrop}
          role="dialog"
        >
          <section className={styles.authModal}>
            <button
              aria-label="Close login"
              className={styles.authModalClose}
              onClick={() => setIsAuthModalOpen(false)}
              type="button"
            >
              ×
            </button>
            <AuthFlow onReady={handleAuthReady} />
          </section>
        </div>
      ) : null}
    </>
  );
}
