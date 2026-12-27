"use client";

import { useMemo } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useAuth, isAuthSessionLoading } from "@/features/auth/auth-provider";
import { getCurrentIdToken } from "@/lib/auth-client";
import { publicConfig } from "@/lib/config";
import { useEditorial } from "@/features/social/editorial";
import { orderedFeed, originals, type FeedPost } from "./catalog";

type FeedPage = { posts: FeedPost[]; nextCursor?: string };

async function fetchPage(following: boolean, signedIn: boolean, cursor: string, signal: AbortSignal) {
  const url = new URL(signedIn ? "feed" : "discover", publicConfig.apiBaseUrl.replace(/\/?$/, "/"));
  if (following) url.searchParams.set("following", "true");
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

export function useFeed(options: { following?: boolean; firstId?: string | null; grid?: boolean } = {}) {
  const { following = false, firstId, grid } = options;
  const { session, account } = useAuth();
  const local = useEditorial(account?.userId);
  const waiting = isAuthSessionLoading(session);
  const feed = useInfiniteQuery({
    queryKey: ["feed", account?.userId ?? null, following],
    enabled: !waiting && (!following || !!account),
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) => fetchPage(following, !!account, pageParam, signal),
    getNextPageParam: (page, _pages, _cursor, previous) =>
      page.nextCursor && !previous.includes(page.nextCursor) ? page.nextCursor : undefined,
    staleTime: 30_000,
  });
  const posts = useMemo(() => {
    const extras = following
      ? originals.filter(item => local.collection[item.profileId]?.saved)
      : originals;
    const live = feed.data?.pages.flatMap(page => page.posts) ?? [];
    // A snap scroller preserves its current DOM target on insertion. Mount
    // the timeline in final order, so an arriving live page opens at the top.
    if ((waiting || feed.isLoading) && !firstId) return [];
    // Avoid inserting later pages above a gallery that the viewer has
    // started reading. Pinned share links still open immediately.
    return orderedFeed(live, !grid && feed.hasNextPage ? extras.filter(p => p.postId === firstId) : extras, firstId);
  }, [feed.data, feed.hasNextPage, feed.isLoading, waiting, firstId, following, grid, local.collection]);
  return { feed, posts, waiting: waiting || feed.isLoading };
}
