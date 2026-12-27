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
    signal,
    cache: signedIn ? "no-store" : "default",
    headers: signedIn ? { authorization: "Bearer " + await getCurrentIdToken() } : undefined,
  });
  if (!response.ok) throw new Error("Couldn’t load new posts.");
  const page: FeedPage = await response.json();
  if (!Array.isArray(page.posts)) throw new Error("Unexpected feed data.");
  return page;
}

export function useFeed(following = false, firstId?: string | null) {
  const { session, account } = useAuth();
  const local = useEditorial(account?.userId);
  const waiting = isAuthSessionLoading(session);
  const feed = useInfiniteQuery({
    queryKey: ["feed", account?.userId ?? null, following],
    enabled: !waiting && (!following || !!account),
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) => fetchPage(following, !!account, pageParam, signal),
    getNextPageParam: page => page.nextCursor || undefined,
    staleTime: 30_000,
  });
  const posts = useMemo(() => {
    const extras = following
      ? originals.filter(item => local.collection[item.profileId]?.saved)
      : originals;
    const live = feed.data?.pages.flatMap(page => page.posts) ?? [];
    return orderedFeed(live, extras, firstId);
  }, [feed.data, firstId, following, local.collection]);
  return { feed, posts, waiting: waiting || feed.isLoading };
}
