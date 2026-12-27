"use client";

import { useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import type { User } from "firebase/auth";
import { useState } from "react";
import { firebaseAuth } from "@/lib/firebase";
import { ActivityAccessError, getActivity, markRead, type ActivityPage } from "./activity-api";

export function useActivity(userId: string, user: User) {
  const client = useQueryClient();
  const queryKey = ["activity", userId];
  const [locked, setLocked] = useState(false);

  async function withAccess<T>(request: Promise<T>, signal?: AbortSignal) {
    try {
      return await request;
    } catch (error) {
      // Never keep private notices on screen after access is revoked, or
      // let a delayed response clear a new sign-in's inbox.
      if (error instanceof ActivityAccessError && !signal?.aborted && firebaseAuth.currentUser === user) {
        setLocked(true);
        client.removeQueries({ queryKey, exact: true });
      }
      throw error;
    }
  }

  const query = useInfiniteQuery({
    queryKey,
    enabled: !locked,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => withAccess(getActivity(user, pageParam, signal), signal),
    getNextPageParam: page => page.nextCursor,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });

  const mark = useMutation({
    mutationFn: (throughId: string) => withAccess(markRead(user, throughId)),
    gcTime: 0,
    onSuccess: throughId => {
      if (firebaseAuth.currentUser !== user) return;
      // Acknowledge only events at or before the server's UUIDv7 watermark.
      // Activity arriving during the request must stay unread.
      client.setQueryData<InfiniteData<ActivityPage>>(queryKey, previous => previous && ({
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
    client.setQueryData<InfiniteData<ActivityPage>>(queryKey, current => current && ({
      pages: current.pages.slice(0, 1),
      pageParams: current.pageParams.slice(0, 1),
    }));
    void query.refetch();
  }

  return { query, mark, refresh, locked };
}
