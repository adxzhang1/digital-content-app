import { useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createThumbnailBatch, replaceThumbnails } from "./thumbnail-batch";
import { fetchPostDetail, fetchThumbnails, profilePostsQueryKey } from "./profile-post-api";
import type { ProfilePostSummary } from "./profile-data";

export function useThumbnailRefresh(username: string) {
  const client = useQueryClient();

  return useMemo(() => {
    const key = profilePostsQueryKey(username);
    const save = (urls: Map<string, string>) => {
      client.setQueryData<ProfilePostSummary[]>(key, (posts) =>
        posts && replaceThumbnails(posts, urls)
      );
      return urls;
    };
    const batch = createThumbnailBatch(async (ids) =>
      save(await fetchThumbnails(username, ids))
    );

    return async (post: ProfilePostSummary) => {
      if (post.supportsThumbnailBatch) return batch(post.postId);

      // Older servers ignore thumbnailIds and would return the entire list.
      const detail = await fetchPostDetail(username, post.postId);
      const url = detail.media.find(item => item.mediaId === post.thumbnail?.mediaId)?.url;
      if (url) save(new Map([[post.postId, url]]));
      return url;
    };
  }, [client, username]);
}
