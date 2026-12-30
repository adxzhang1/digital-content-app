import { useMemo } from "react";
import { useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { useAuth } from "@/features/auth/auth-provider";
import { firebaseAuth } from "@/lib/firebase";
import { createThumbnailBatch, replaceThumbnails } from "./thumbnail-batch";
import { withPostAccess } from "./post-access";
import { postsPageKey, type PostsPage } from "./post-cache";
import { fetchThumbnails } from "./profile-post-api";

export function useThumbnailRefresh(username: string) {
  const client = useQueryClient();
  const { account, firebaseUser } = useAuth();
  const userId = account?.userId;

  return useMemo(() => {
    const key = postsPageKey(username, userId);
    return createThumbnailBatch(async (ids) => {
      if (userId && firebaseAuth.currentUser !== firebaseUser) return new Map();
      const urls = await withPostAccess(client, userId, undefined, () =>
        fetchThumbnails(username, ids, Boolean(userId)));
      if (userId && firebaseAuth.currentUser !== firebaseUser) return new Map();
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
  }, [client, username, userId, firebaseUser]);
}
