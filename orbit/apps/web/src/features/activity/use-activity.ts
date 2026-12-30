"use client";

import { infiniteQueryOptions, useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import type { User } from "firebase/auth";
import { useState } from "react";
import { firebaseAuth } from "@/lib/firebase";
import { ActivityAccessError, getActivity, markRead, type ActivityPage, type ActivityScope } from "./activity-api";

export function useActivity(userId: string, user: User, scope: ActivityScope) {
  const client = useQueryClient();
  const root = ["activity", userId];
  const [locked, setLocked] = useState(false);

  async function withAccess<T>(request: Promise<T>, signal?: AbortSignal) {
    try {
      return await request;
    } catch (error) {
      // Never keep private notices on screen after access is revoked, or
      // let a delayed response clear a new sign-in's inbox.
      if (error instanceof ActivityAccessError && !signal?.aborted && firebaseAuth.currentUser === user) {
        setLocked(true);
        client.removeQueries({ queryKey: root });
      }
      throw error;
    }
  }

  // Keep both histories while the inbox is mounted, but request only the
  // selected one. Switching filters must not replay pages or share cursors.
  function options(source: ActivityScope) {
    return infiniteQueryOptions({
      queryKey: [...root, source],
      enabled: !locked && scope === source,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam, signal }) => withAccess(getActivity(user, source, pageParam, signal), signal),
      getNextPageParam: (page, _pages, _cursor, previous) =>
        page.nextCursor && !previous.includes(page.nextCursor) ? page.nextCursor : undefined,
      gcTime: 0,
      staleTime: Infinity,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      retry: false,
    });
  }
  const all = useInfiniteQuery(options("all"));
  const notices = useInfiniteQuery(options("notices"));
  const query = scope === "notices" ? notices : all;

  const mark = useMutation({
    mutationFn: (throughId: string) => withAccess(markRead(user, throughId)),
    gcTime: 0,
    onSuccess: throughId => {
      if (firebaseAuth.currentUser !== user) return;
      // Acknowledge only events at or before the server's UUIDv7 watermark.
      // Activity arriving during the request must stay unread.
      client.setQueriesData<InfiniteData<ActivityPage>>({ queryKey: root }, previous => previous && ({
        ...previous,
        pages: previous.pages.map(page => ({
          ...page,
          events: page.events.map(event =>
            !event.read && event.id <= throughId ? { ...event, read: true } : event,
          ),
        })),
      }));
    },
  });

  function refresh() {
    mark.reset();
    // Refresh the newest page only. Refetching every previously opened page
    // would re-sign an entire archive of avatars on every refresh.
    client.setQueryData<InfiniteData<ActivityPage>>([...root, scope], current => current && ({
      pages: current.pages.slice(0, 1),
      pageParams: current.pageParams.slice(0, 1),
    }));
    void query.refetch();
  }

  return { query, mark, refresh, locked, canMark: scope === "all" && !all.isFetching && !notices.isFetching };
}
