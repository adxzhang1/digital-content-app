"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { isAuthSessionLoading, useAuth } from "@/features/auth/auth-provider";
import { fetchProfilePostsPage, postsPageKey } from "./profile-post-api";

export function useProfilePosts(username: string, enabled: boolean) {
  const { account, session } = useAuth();
  return useInfiniteQuery({
    enabled: enabled && !isAuthSessionLoading(session),
    queryKey: postsPageKey(username, account?.userId),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      fetchProfilePostsPage(username, Boolean(account), pageParam, signal),
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}
