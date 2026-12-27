"use client";

import { useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { getActivity, markRead, type ActivityPage } from "./activity-api";

export function useActivity(userId: string) {
  const client = useQueryClient();
  const queryKey = ["activity", userId];
  const query = useInfiniteQuery({
    queryKey,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => getActivity(pageParam, signal),
    getNextPageParam: page => page.nextCursor,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });

  const mark = useMutation({
    mutationFn: markRead,
    onSuccess: throughId => {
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

  return { query, mark, refresh };
}
