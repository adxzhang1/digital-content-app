"use client";

import { useCallback, useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/features/auth/auth-provider";
import { detailOptions } from "@/features/profile/profile-post-api";
import { PostAccessDenied } from "@/features/profile/post-cache";
import { useProfilePosts } from "@/features/profile/use-profile-posts";
import {
  PostFeedViewer,
  type PostFeedPost,
} from "@/features/post-feed/post-feed-viewer";
import { ProfileLoading, ProfileRoute, ProfileUnavailable } from "../../../profile-route";
import styles from "./post-feed-page.module.css";

export function PostFeedPage() {
  return (
    <div data-post-viewer>
      <ProfileRoute>
        {({ username, postId }) => postId
          ? <PostFeed initialPostId={postId} username={username} />
          : <ProfileUnavailable />}
      </ProfileRoute>
    </div>
  );
}

function PostFeed({ initialPostId, username }: { initialPostId: string; username: string }) {
  const { account } = useAuth();
  const query = useProfilePosts(username, true);
  const posts = useMemo<PostFeedPost[]>(() =>
    query.data?.pages.flatMap(page => page.posts.map(post => ({ ...post, username }))) ?? [],
    [query.data, username],
  );
  const listed = posts.some(post => post.postId === initialPostId);
  const denied = query.error instanceof PostAccessDenied;

  // A shared URL may name a post older than the first page. Resolve that
  // single post directly rather than reading the creator's entire archive.
  const direct = useQuery({
    ...detailOptions(username, initialPostId, account?.userId),
    enabled: !denied && !listed && !query.isPending,
  });
  const directPosts = useMemo<PostFeedPost[]>(() => direct.data
    ? [{ ...direct.data, username, thumbnail: null }]
    : [], [direct.data, username]);

  const closeFeed = useCallback(() => {
    const profile = `/profiles/${encodeURIComponent(username)}/`;
    const referrer = document.referrer && new URL(document.referrer);
    if (referrer && referrer.origin === location.origin &&
        referrer.pathname === profile && history.length > 1) {
      history.back();
    } else {
      location.replace(profile);
    }
  }, [username]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (!document.querySelector('dialog[open], [role="dialog"]')) closeFeed();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeFeed]);

  if (query.isPending || (!denied && !listed && direct.isPending)) return <ProfileLoading />;

  if (denied || (!listed && (!direct.data || direct.isError))) {
    return (
      <main className={styles.unavailable}>
        <p role="alert">{(denied ? query.error : direct.error)?.message ?? "This post is unavailable."}</p>
        <button onClick={() => void (denied ? query : direct).refetch()}>Try again</button>
        <button onClick={closeFeed}>View profile</button>
      </main>
    );
  }

  return (
    <>
      <title>{`Posts by @${username} • Orbit`}</title>
      <PostFeedViewer
        initialPostId={initialPostId}
        onActivePostChange={(post) => {
          const path = `/profiles/${encodeURIComponent(username)}/posts/${encodeURIComponent(post.postId)}/`;
          if (path !== location.pathname) history.replaceState(history.state, "", path);
        }}
        onClose={closeFeed}
        onPostDeleted={() => location.replace(`/profiles/${encodeURIComponent(username)}/`)}
        posts={listed ? posts : directPosts}
        loadMore={listed && query.hasNextPage && !query.isFetching && !query.isFetchNextPageError
          ? query.fetchNextPage : undefined}
      />
      {listed && !query.isFetching && query.hasNextPage &&
        (query.isFetchNextPageError || !query.data?.pages.at(-1)?.posts.length) && (
        <button className={styles.retry} onClick={() => void query.fetchNextPage()}>
          {query.isFetchNextPageError ? "Retry loading more posts" : "Load more posts"}
        </button>
      )}
    </>
  );
}
