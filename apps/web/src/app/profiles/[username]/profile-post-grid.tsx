"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  isAuthSessionLoading,
  isAuthSessionReady,
  useAuth,
} from "@/features/auth/auth-provider";
import { AuthFlow } from "../../auth/auth-flow";
import styles from "./page.module.css";
import {
  fetchPostDetail,
  fetchProfilePosts,
  fetchThumbnails,
  profilePostsQueryKey,
} from "@/features/profile/profile-post-api";
import { isMediaExpired } from "@/features/profile/media-refresh";
import { createThumbnailBatch } from "@/features/profile/thumbnail-batch";
import type { ProfilePostSummary } from "@/features/profile/profile-data";

type ProfilePostGridProps = {
  username: string;
};

type PreviewProps = {
  username: string;
  post: ProfilePostSummary;
  renew: ReturnType<typeof createThumbnailBatch>;
};

const previewQueryKey = (username: string, post: ProfilePostSummary) => [
  ...profilePostsQueryKey(username),
  "thumbnail",
  post.postId,
  post.thumbnail?.mediaId,
];

function PreviewImage({ url, onError }: { url: string; onError: () => void }) {
  return (
    <img
      alt=""
      className={styles.postImage}
      src={url}
      onError={onError}
    />
  );
}

function RenewedPreview({ username, post, renew }: PreviewProps) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const { data: url, isPending, isFetching } = useQuery({
    queryKey: previewQueryKey(username, post),
    queryFn: async () => {
      // Older list handlers ignore unknown parameters and would return the
      // entire profile. Use the single-post route until batching is deployed.
      if (!post.supportsThumbnailBatch) {
        const detail = await fetchPostDetail(username, post.postId);
        return detail.media.find(item => item.mediaId === post.thumbnail?.mediaId)?.url ?? null;
      }
      return (await renew(post.postId)) ?? null;
    },
    staleTime: ({ state }) => state.data && !isMediaExpired(state.data) ? Infinity : 0,
    refetchOnReconnect: false,
    retry: false,
  });

  if (isPending || (isFetching && (!url || isMediaExpired(url)))) {
    return <span role="status" aria-label="Loading preview" className={styles.previewLoading} />;
  }
  if (!url || url === failedUrl) {
    return <span className={styles.previewFallback}>Open post</span>;
  }
  return <PreviewImage url={url} onError={() => setFailedUrl(url)} />;
}

function PostPreview({ username, post, renew }: PreviewProps) {
  const queryClient = useQueryClient();
  const link = useRef<HTMLAnchorElement>(null);
  const imageUrl = post.thumbnail?.url;
  const [source, setSource] = useState<"waiting" | "original" | "renew">("waiting");

  // Already displayed images can stay on screen after their URLs expire.
  useEffect(() => {
    if (!link.current || !imageUrl) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      const cached = queryClient.getQueryData<string>(previewQueryKey(username, post));
      setSource(cached || isMediaExpired(imageUrl) ? "renew" : "original");
    });
    observer.observe(link.current);
    return () => observer.disconnect();
  }, [imageUrl, post, queryClient, username]);

  return (
    <Link
      ref={link}
      aria-label={post.caption || "Open post"}
      className={styles.post}
      href={`/profiles/${encodeURIComponent(username)}/posts/${encodeURIComponent(post.postId)}`}
    >
      {source === "original" && imageUrl ? (
        <PreviewImage url={imageUrl} onError={() => setSource("renew")} />
      ) : source === "renew" ? (
        <RenewedPreview username={username} post={post} renew={renew} />
      ) : null}
    </Link>
  );
}

export function ProfilePostGrid({
  username,
}: ProfilePostGridProps) {
  const auth = useAuth();
  const isAccountReady = isAuthSessionReady(auth.session);
  const isAccountPending = isAuthSessionLoading(auth.session);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const renew = useMemo(
    () => createThumbnailBatch((ids) => fetchThumbnails(username, ids)),
    [username]
  );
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
            <PostPreview
              renew={renew}
              username={username}
              key={post.postId}
              post={post}
            />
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
