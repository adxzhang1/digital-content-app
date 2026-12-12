import { fetchFreshMedia } from "./media-refresh";
import { getCurrentIdToken } from "@/lib/auth-client";
import { publicConfig } from "@/lib/config";
import type { ProfilePostDetail, ProfilePostSummary } from "./profile-data";

const apiBaseUrl = publicConfig.apiBaseUrl;

export const profilePostsQueryRoot = ["profile-posts"];

export const postDetailQueryRoot = ["post-detail"];

export const profilePostsQueryKey = (username: string) => [
  ...profilePostsQueryRoot,
  username,
];

export const postDetailQueryKey = (username: string, postId: string) => [
  ...postDetailQueryRoot,
  username,
  postId,
];

export async function fetchProfilePosts(username: string) {
  const idToken = await getCurrentIdToken();
  const response = await fetch(`${apiBaseUrl}/profiles/${username}/posts`, {
    cache: "no-store",
    headers: {
      authorization: `Bearer ${idToken}`,
    },
  });
  const data = (await response.json()) as {
    posts?: ProfilePostSummary[];
    message?: string;
  };

  if (!response.ok || !data.posts) {
    throw new Error(data.message ?? "Could not load posts.");
  }

  return data.posts;
}

export async function fetchThumbnails(username: string, ids: string[]) {
  const idToken = await getCurrentIdToken();
  const params = new URLSearchParams({ thumbnailIds: ids.join(",") });
  const response = await fetch(`${apiBaseUrl}/profiles/${username}/posts?${params}`, {
    cache: "no-store",
    headers: { authorization: `Bearer ${idToken}` },
  });
  if (!response.ok) throw new Error("Could not renew previews.");

  const { thumbnails } = await response.json() as {
    thumbnails: Pick<ProfilePostSummary, "postId" | "thumbnail">[];
  };
  const urls = new Map<string, string>();
  for (const { postId, thumbnail } of thumbnails) {
    if (thumbnail?.url) urls.set(postId, thumbnail.url);
  }
  return urls;
}

export function fetchPostDetail(username: string, postId: string) {
  return fetchFreshMedia(() => loadPostDetail(username, postId));
}

async function loadPostDetail(username: string, postId: string) {
  const idToken = await getCurrentIdToken();
  const response = await fetch(
    `${apiBaseUrl}/profiles/${username}/posts/${postId}`,
    {
      cache: "no-store",
      headers: {
        authorization: `Bearer ${idToken}`,
      },
    }
  );
  const data = (await response.json()) as {
    post?: ProfilePostDetail;
    message?: string;
  };

  if (!response.ok || !data.post) {
    throw new Error(data.message ?? "Could not load post.");
  }

  return data.post;
}

export async function setPostLike(username: string, postId: string, liked: boolean) {
  const idToken = await getCurrentIdToken();
  const response = await fetch(
    `${apiBaseUrl}/profiles/${username}/posts/${postId}/like`,
    {
      method: liked ? "POST" : "DELETE",
      headers: {
        authorization: `Bearer ${idToken}`,
      },
    }
  );
  const data = (await response.json()) as { liked?: boolean; likeCount?: number };
  if (!response.ok || typeof data.liked !== "boolean" || typeof data.likeCount !== "number") {
    throw new Error("Could not update like.");
  }
  return { liked: data.liked, likeCount: data.likeCount };
}

export async function deletePost({
  deleteMode = "soft",
  post,
  username,
}: {
  deleteMode?: "soft" | "force";
  post: ProfilePostDetail;
  username: string;
}) {
  const idToken = await getCurrentIdToken();
  const forceDeleteQuery = deleteMode === "force" ? "?deleteMode=force" : "";
  const response = await fetch(
    `${apiBaseUrl}/profiles/${username}/posts/${post.postId}${forceDeleteQuery}`,
    {
      method: "DELETE",
      headers: {
        authorization: `Bearer ${idToken}`,
      },
    }
  );
  const data = (await response.json()) as { message?: string };

  if (!response.ok) {
    throw new Error(data.message ?? "Could not delete post.");
  }
}
