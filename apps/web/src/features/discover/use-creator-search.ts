"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { usernamePattern, usernamePrefixPattern } from "@digital-content/core/profiles";
import { publicConfig } from "@/lib/config";
import { uniqueCreators, type Creator } from "./catalog";

type Page = { profiles: Creator[]; nextCursor?: string };

async function search(q: string, cursor: string, signal: AbortSignal): Promise<Page> {
  const url = new URL("creators/search", publicConfig.apiBaseUrl.replace(/\/?$/, "/"));
  url.searchParams.set("q", q);
  if (cursor) url.searchParams.set("cursor", cursor);
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    cache: "no-store",
  });
  if (!response.ok) throw new Error("Couldn’t search creators.");
  const page = await response.json() as Page;
  if (!Array.isArray(page?.profiles) || page.profiles.length > 12 ||
      !page.profiles.every(creator =>
        typeof creator?.profileId === "string" && creator.profileId.length > 0 &&
        typeof creator.displayName === "string" && typeof creator.username === "string" &&
        usernamePattern.test(creator.username) && creator.username.startsWith(q)
      )) throw new Error("Unexpected creator directory response.");
  const next = page.nextCursor;
  if (next !== undefined && (typeof next !== "string" || !usernamePattern.test(next) || !next.startsWith(q))) {
    throw new Error("Invalid creator directory cursor.");
  }
  return page;
}

export function useCreatorSearch(term: string) {
  const normalized = term.trim().replace(/^@/, "").toLowerCase();
  const prefix = usernamePrefixPattern.test(normalized) ? normalized : "";
  const [settled, setSettled] = useState("");
  useEffect(() => {
    if (!prefix) return;
    const timer = setTimeout(() => setSettled(prefix), 300);
    return () => clearTimeout(timer);
  }, [prefix]);

  // Switch keys immediately so clearing or changing the input cancels the
  // previous request and hides old results even during the debounce.
  const q = prefix === settled ? prefix : "";
  const query = useInfiniteQuery({
    queryKey: ["creator-search", q],
    enabled: Boolean(q),
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) => search(q, pageParam, signal),
    getNextPageParam: (page, _pages, cursor) =>
      page.nextCursor && page.nextCursor > cursor ? page.nextCursor : undefined,
    staleTime: 60_000,
    gcTime: 2 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const creators = useMemo(() =>
    uniqueCreators(query.data?.pages.flatMap(page => page.profiles) ?? []), [query.data]);

  function loadMore() {
    if (q && query.hasNextPage && !query.isFetching) {
      void query.fetchNextPage({ cancelRefetch: false });
    }
  }

  function retry() {
    if (!q || query.isFetching) return;
    if (query.isFetchNextPageError) loadMore();
    else void query.refetch({ cancelRefetch: false });
  }

  return {
    creators,
    loading: Boolean(prefix && (!q || query.isFetching)),
    error: Boolean(q && query.isError && !query.isFetching),
    more: Boolean(q && query.hasNextPage),
    loadMore,
    retry,
  };
}
