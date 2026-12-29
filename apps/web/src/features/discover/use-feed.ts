"use client";

import { useMemo } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useAuth, isAuthSessionLoading } from "@/features/auth/auth-provider";
import { getCurrentIdToken } from "@/lib/auth-client";
import { publicConfig } from "@/lib/config";
import { checkPostAccess, withPostAccess } from "@/features/profile/post-access";
import { useMutedCreators } from "@/features/social/muted-creators";
import { useEditorial } from "@/features/social/editorial";
import type { Orbit } from "@/features/orbits/orbit-api";
import { orderedFeed, originals, type FeedPost } from "./catalog";
import { nextFeedCursor, type FeedPosition } from "@digital-content/core/feed-cursor";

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
  checkPostAccess(response);
  if (!response.ok) throw new Error("Couldn’t load new posts.");
  const page: FeedPage = await response.json();
  if (!Array.isArray(page.posts)) throw new Error("Unexpected feed data.");
  return page;
}

export function useFeed(options: { following?: boolean; firstId?: string | null; gallery?: FeedPost[]; orbit?: Orbit } = {}) {
  const { following = false, firstId, gallery, orbit } = options;
  const { session, account } = useAuth();
  const local = useEditorial(account?.userId);
  const { muted } = useMutedCreators(account?.userId);
  const waiting = isAuthSessionLoading(session);
  const live = orbit ? !!account && orbit.profileIds.some(id => !id.startsWith("orbit-")) : !following || !!account;
  const feed = useInfiniteQuery({
    queryKey: ["feed", account?.userId ?? null, following, orbit?.orbitId, orbit?.revision],
    enabled: !waiting && live,
    initialPageParam: "",
    queryFn: ({ pageParam, signal, client }) => withPostAccess(client, account?.userId, signal, () =>
      fetchPage(following, !!account, pageParam, signal, orbit?.orbitId)),
    getNextPageParam: (page, pages, _cursor, previous) => nextFeedCursor(page, pages, previous),
    staleTime: 30_000,
  });
  const ordered = useMemo(() => {
    // A snap scroller preserves its current DOM target on insertion. Mount
    // the timeline in final order, so an arriving live page opens at the top.
    if ((waiting || feed.isLoading) && !firstId) return [];
    const pages = feed.data?.pages ?? [];
    const live = pages.flatMap(page => page.posts);
    // Spotlight prioritizes the live archive. In a curated or followed feed,
    // selected Originals belong on page one, even if no live posts survived
    // access checks. Explore also keeps its gallery ahead of later pages.
    if (!gallery && !orbit && !following) {
      return orderedFeed(live, feed.hasNextPage ? originals.filter(p => p.postId === firstId) : originals, firstId);
    }
    const extras = gallery ?? originals.filter(post => orbit
      ? orbit.profileIds.includes(post.profileId)
      : local.collection[post.profileId]?.saved);
    return orderedFeed(live, extras, firstId, pages[0]?.posts.length ?? 0);
  }, [feed.data, feed.hasNextPage, feed.isLoading, waiting, firstId, following, gallery, local.collection, orbit]);
  // Spotlight and Following are recommendations. An explicit link or
  // hand-picked collection can still open a muted creator's work.
  const posts = useMemo(() => {
    if (gallery || orbit || !muted.size) return ordered;
    return ordered.filter(post => post.postId === firstId || !muted.has(post.profileId));
  }, [ordered, muted, firstId, gallery, orbit]);
  return { feed, posts, hidden: posts.length < ordered.length, waiting: waiting || feed.isLoading };
}
