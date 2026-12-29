"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { isAuthSessionLoading, useAuth } from "@/features/auth/auth-provider";
import { postsPageKey } from "./post-cache";
import { fetchProfilePostsPage } from "./profile-post-api";
import { withPostAccess } from "./post-access";

export function useProfilePosts(username: string, enabled: boolean) {
  const { account, session } = useAuth();
  return useInfiniteQuery({
    enabled: enabled && !isAuthSessionLoading(session),
    queryKey: postsPageKey(username, account?.userId),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal, client }) => withPostAccess(client, account?.userId, signal, () =>
      fetchProfilePostsPage(username, Boolean(account), pageParam, signal)),
    getNextPageParam: (page, _pages, _cursor, previous) =>
      page.nextCursor && !previous.includes(page.nextCursor) ? page.nextCursor : undefined,
  });
}
