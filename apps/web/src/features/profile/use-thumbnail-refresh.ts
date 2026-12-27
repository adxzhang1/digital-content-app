import { useMemo } from "react";
import { useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { useAuth } from "@/features/auth/auth-provider";
import { createThumbnailBatch, replaceThumbnails } from "./thumbnail-batch";
import { fetchThumbnails, postsPageKey, type PostsPage } from "./profile-post-api";

export function useThumbnailRefresh(username: string) {
  const client = useQueryClient();
  const userId = useAuth().account?.userId;

  return useMemo(() => {
    const key = postsPageKey(username, userId);
    return createThumbnailBatch(async (ids) => {
      const urls = await fetchThumbnails(username, ids, Boolean(userId));
      if (urls.size) {
        client.setQueryData<InfiniteData<PostsPage>>(key, (data) => data && ({
          ...data,
          pages: data.pages.map((page) => ({
            ...page,
            posts: replaceThumbnails(page.posts, urls),
          })),
        }));
      }
      return urls;
    });
  }, [client, username, userId]);
}
