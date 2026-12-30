import { useMemo } from "react";
import { mediaExpiresAt } from "@/features/profile/media-refresh";
import type { ProfilePostDetail } from "@/features/profile/profile-data";
import { useNextMediaExpiry } from "@/features/profile/use-media-expiry";
import type { FeedPost } from "./catalog";

export function withFeedDetail(post: FeedPost, detail?: ProfilePostDetail): FeedPost {
  return !post.locked && detail && !detail.checkFollowerAccess && !post.postId.startsWith("orbit-")
    ? { ...post, ...detail }
    : post;
}

export function previewOnly(post: FeedPost): FeedPost {
  return {
    ...post, locked: true, caption: "", location: undefined, media: [],
    liked: false, saved: false, likeCount: 0, commentCount: 0,
  };
}

// Passive listings share one timer. Project before filtering so searches and
// creator covers can't surface a private caption or photo after its grant ends.
// Opening a post still uses the original query to check access again.
export function useListingPosts(posts: FeedPost[]) {
  const deadlines = useMemo(() => posts.map(post =>
    post.locked || post.visibility === "PUBLIC" ? Infinity : mediaExpiresAt(post)
  ), [posts]);
  const next = useNextMediaExpiry(Infinity, deadlines);
  return useMemo(() => posts.map((post, index) =>
    deadlines[index] < next ? previewOnly(post) : post
  ), [deadlines, next, posts]);
}
