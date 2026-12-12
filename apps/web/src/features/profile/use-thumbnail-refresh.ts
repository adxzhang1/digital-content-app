import { useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createThumbnailBatch, replaceThumbnails } from "./thumbnail-batch";
import { fetchThumbnails, profilePostsQueryKey } from "./profile-post-api";
import type { ProfilePostSummary } from "./profile-data";

export function useThumbnailRefresh(username: string) {
  const client = useQueryClient();

  return useMemo(() => {
    const key = profilePostsQueryKey(username);
    return createThumbnailBatch(async (ids) => {
      const urls = await fetchThumbnails(username, ids);
      if (urls.size) {
        client.setQueryData<ProfilePostSummary[]>(key, (posts) =>
          posts && replaceThumbnails(posts, urls)
        );
      }
      return urls;
    });
  }, [client, username]);
}
