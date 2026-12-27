"use client";

import { useState } from "react";
import { Crown, Grid3X3, Images, LoaderCircle } from "lucide-react";
import { useProfilePosts } from "@/features/profile/use-profile-posts";
import { useThumbnailRefresh } from "@/features/profile/use-thumbnail-refresh";
import styles from "./page.module.css";
import { PostThumbnail } from "./post-thumbnail";

export function ProfilePostGrid({ username }: { username: string }) {
  const [membersOnly, setMembersOnly] = useState(false);
  const renew = useThumbnailRefresh(username);
  const query = useProfilePosts(username, true);
  const posts = query.data?.pages.flatMap(page => page.posts) ?? [];
  const visible = membersOnly ? posts.filter(post => post.visibility === "MEMBERS") : posts;

  return (
    <section aria-label="Posts">
      <div className={styles.feedTabs} role="group" aria-label="Filter posts">
        <button type="button" aria-pressed={!membersOnly} onClick={() => setMembersOnly(false)}>
          <Grid3X3 size={17} aria-hidden /> Posts
        </button>
        <button type="button" aria-pressed={membersOnly} onClick={() => setMembersOnly(true)}>
          <Crown size={18} aria-hidden /> Members only
        </button>
      </div>
      {query.isPending ? (
        <div className={styles.empty} role="status" aria-label="Loading posts">
          <LoaderCircle className={styles.loader} aria-hidden />
        </div>
      ) : visible.length > 0 ? (
        <div className={styles.grid}>
          {visible.map((post) => (
            <PostThumbnail key={post.postId} post={post} username={username} renew={renew} />
          ))}
        </div>
      ) : !query.isError ? (
        <div role="status" className={styles.empty}>
          <Images size={32} aria-hidden />
          {query.hasNextPage
            ? "No matches in the posts loaded so far."
            : membersOnly ? "No members-only posts yet." : "No posts yet."}
        </div>
      ) : null}
      {(query.isError || query.hasNextPage) && (
        <div className={styles.footer}>
          {query.isError && <p role="alert">Couldn’t load {query.isFetchNextPageError && "more "}posts.</p>}
          <button
            type="button"
            className={styles.load}
            disabled={query.isFetching}
            onClick={() => query.hasNextPage ? void query.fetchNextPage() : void query.refetch()}
          >
            {query.isFetching ? "Loading…" : query.isError ? "Try again" : "Load more posts"}
          </button>
        </div>
      )}
    </section>
  );
}
