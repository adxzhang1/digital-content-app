"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/features/auth/auth-provider";
import { firebaseAuth } from "@/lib/firebase";
import { detailOptions, PostUnavailable } from "@/features/profile/profile-post-api";
import { PostAccessDenied } from "@/features/profile/post-cache";
import { useProfilePosts } from "@/features/profile/use-profile-posts";
import {
  PostFeedViewer,
  type PostFeedPost,
} from "@/features/post-feed/post-feed-viewer";
import { ProfileLoading, ProfileRoute, ProfileUnavailable } from "../../../profile-route";
import { canReturnToPostSource } from "../../../viewer-return";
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
  const { account, firebaseUser, session } = useAuth();
  const entryUser = useRef<typeof firebaseUser | undefined>(undefined);
  useEffect(() => {
    if (entryUser.current === undefined && (session.status === "ready" || session.status === "unauthenticated")) {
      entryUser.current = firebaseUser;
    }
  }, [firebaseUser, session.status]);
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
    // A definitive detail 404 also removes the post from this list. Don't
    // repeat that same request as a permalink lookup. Try again stays manual.
    enabled: detail => !denied && !listed && !query.isPending && !(detail.state.error instanceof PostUnavailable),
  });
  const directPosts = useMemo<PostFeedPost[]>(() => direct.data
    ? [{ ...direct.data, username, thumbnail: null }]
    : [], [direct.data, username]);

  const viewProfile = useCallback(() => {
    location.replace(`/profiles/${encodeURIComponent(username)}/`);
  }, [username]);

  const closeFeed = useCallback(() => {
    if ((session.status === "ready" || session.status === "unauthenticated") &&
        entryUser.current === firebaseUser && firebaseAuth.currentUser === firebaseUser &&
        canReturnToPostSource(username, account?.username)) {
      history.back();
    } else {
      viewProfile();
    }
  }, [account?.username, firebaseUser, session.status, username, viewProfile]);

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
        <button onClick={viewProfile}>View profile</button>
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
        onPostDeleted={viewProfile}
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
