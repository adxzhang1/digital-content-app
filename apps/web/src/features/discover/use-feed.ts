"use client";

import { useMemo } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useAuth, isAuthSessionLoading } from "@/features/auth/auth-provider";
import { getCurrentIdToken } from "@/lib/auth-client";
import { publicConfig } from "@/lib/config";
import { useMutedCreators } from "@/features/social/muted-creators";
import { useEditorial } from "@/features/social/editorial";
import type { Orbit } from "@/features/orbits/orbit-api";
import { orderedFeed, originals, type FeedPost } from "./catalog";
import { nextFeedCursor, type FeedPosition } from "./feed-cursor";

type FeedPage = FeedPosition & { posts: FeedPost[] };

async function fetchPage(following: boolean, signedIn: boolean, cursor: string, signal: AbortSignal, orbitId?: string) {
  const url = new URL(signedIn ? "feed" : "discover", publicConfig.apiBaseUrl.replace(/\/?$/, "/"));
  if (following) url.searchParams.set("following", "true");
  if (orbitId) url.searchParams.set("orbitId", orbitId);
  if (cursor) url.searchParams.set("cursor", cursor);
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    cache: signedIn ? "no-store" : "default",
    headers: signedIn ? { authorization: "Bearer " + await getCurrentIdToken() } : undefined,
  });
  if (!response.ok) throw new Error("Couldn’t load new posts.");
  const page: FeedPage = await response.json();
  if (!Array.isArray(page.posts)) throw new Error("Unexpected feed data.");
  return page;
}

export function useFeed(options: { following?: boolean; firstId?: string | null; grid?: boolean; orbit?: Orbit } = {}) {
  const { following = false, firstId, grid, orbit } = options;
  const { session, account } = useAuth();
  const local = useEditorial(account?.userId);
  const { muted } = useMutedCreators(account?.userId);
  const waiting = isAuthSessionLoading(session);
  const live = orbit ? !!account && orbit.profileIds.some(id => !id.startsWith("orbit-")) : !following || !!account;
  const feed = useInfiniteQuery({
    queryKey: ["feed", account?.userId ?? null, following, orbit?.orbitId, orbit?.revision],
    enabled: !waiting && live,
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) => fetchPage(following, !!account, pageParam, signal, orbit?.orbitId),
    getNextPageParam: (page, pages, _cursor, previous) => nextFeedCursor(page, pages, previous),
    staleTime: 30_000,
  });
  const ordered = useMemo(() => {
    const extras = orbit
      ? originals.filter(post => orbit.profileIds.includes(post.profileId))
      : following ? originals.filter(item => local.collection[item.profileId]?.saved) : originals;
    const live = feed.data?.pages.flatMap(page => page.posts) ?? [];
    // A snap scroller preserves its current DOM target on insertion. Mount
    // the timeline in final order, so an arriving live page opens at the top.
    if ((waiting || feed.isLoading) && !firstId) return [];
    // Avoid inserting later pages above a gallery that the viewer has
    // started reading. Pinned share links still open immediately.
    return orderedFeed(live, !grid && feed.hasNextPage ? extras.filter(p => p.postId === firstId) : extras, firstId);
  }, [feed.data, feed.hasNextPage, feed.isLoading, waiting, firstId, following, grid, local.collection, orbit]);
  // Spotlight and Following are recommendations. An explicit link or
  // hand-picked collection can still open a muted creator's work.
  const posts = useMemo(() => {
    if (grid || orbit || !muted.size) return ordered;
    return ordered.filter(post => post.postId === firstId || !muted.has(post.profileId));
  }, [ordered, muted, firstId, grid, orbit]);
  return { feed, posts, hidden: posts.length < ordered.length, waiting: waiting || feed.isLoading };
}
