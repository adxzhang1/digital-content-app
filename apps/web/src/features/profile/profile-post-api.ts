import type { QueryFunctionContext } from "@tanstack/react-query";
import { getCurrentIdToken } from "@/lib/auth-client";
import { publicConfig } from "@/lib/config";
import { profileSubscriptionQueryKey } from "@/features/subscriptions/subscription-api";
import { fetchFreshMedia } from "./media-refresh";
import { recordMediaDeletion } from "./pending-media-deletions";
import { checkPostAccess, withPostAccess } from "./post-access";
import { postDetailQueryKey, restoreCheckedPost, revokePostAccess, type PostsPage } from "./post-cache";
import type { PostVisibility, ProfilePostDetail, ProfilePostSummary } from "./profile-data";

export {
  postDetailQueryKey, postDetailQueryRoot, profilePostsQueryKey, profilePostsQueryRoot, postsPageKey, type PostsPage,
} from "./post-cache";

const apiBaseUrl = publicConfig.apiBaseUrl;

async function requestPosts(
  username: string,
  suffix: string,
  authenticated: boolean,
  signal?: AbortSignal,
) {
  const prefix = authenticated ? "" : "/public";
  const url = `${apiBaseUrl}${prefix}/profiles/${encodeURIComponent(username)}/posts${suffix}`;
  const timeout = AbortSignal.timeout(12_000);
  return fetch(url, {
    cache: "no-store",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: authenticated
      ? { authorization: `Bearer ${await getCurrentIdToken()}` }
      : undefined,
  });
}

export async function fetchProfilePostsPage(
  username: string,
  authenticated: boolean,
  cursor?: string,
  signal?: AbortSignal,
): Promise<PostsPage> {
  const suffix = cursor ? `?${new URLSearchParams({ cursor })}` : "";
  const response = await requestPosts(username, suffix, authenticated, signal);
  checkPostAccess(response);
  const data = await response.json() as PostsPage & { message?: string };
  if (!response.ok || !Array.isArray(data.posts)) {
    throw new Error(data.message ?? "Could not load posts.");
  }

  return data;
}

export async function fetchProfilePosts(username: string) {
  return (await fetchProfilePostsPage(username, true)).posts;
}

export async function fetchThumbnails(username: string, ids: string[], authenticated: boolean) {
  const params = new URLSearchParams({ thumbnailIds: ids.join(",") });
  const response = await requestPosts(username, `?${params}`, authenticated);
  checkPostAccess(response);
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

export class PostUnavailable extends Error {}

export function detailOptions(username: string, postId: string, userId?: string) {
  return {
    queryKey: [...postDetailQueryKey(username, postId), userId ?? null],
    queryFn: async ({ client, signal }: QueryFunctionContext) => {
      try {
        const post = await withPostAccess(client, userId, signal, () =>
          fetchFreshMedia(() => loadPostDetail(username, postId, Boolean(userId), signal)));
        if (post.locked && !signal.aborted) {
          revokePostAccess(client, username, userId, {
            kind: "locked", postId, profileId: post.profileId, visibility: post.visibility,
            publicPreview: post.publicPreview, membershipPlan: post.membershipPlan,
          });
          // Refresh any existing CTA state after access changed outside this tab.
          if (userId && post.visibility === "FOLLOWERS") {
            void client.invalidateQueries({ queryKey: [...profileSubscriptionQueryKey(post.profileId), userId] });
          } else if (userId && post.visibility === "MEMBERS") {
            void client.invalidateQueries({ queryKey: ["billing", "offer", userId, post.profileId] });
          }
        } else if (userId && !signal.aborted) {
          restoreCheckedPost(client, username, userId, post);
        }
        return post;
      } catch (error) {
        if (error instanceof PostUnavailable && !signal.aborted) {
          revokePostAccess(client, username, userId, { kind: "deleted", postId });
        }
        throw error;
      }
    },
  };
}

export function fetchPostDetail(username: string, postId: string) {
  return fetchFreshMedia(() => loadPostDetail(username, postId, true));
}

async function loadPostDetail(
  username: string,
  postId: string,
  authenticated: boolean,
  signal?: AbortSignal,
): Promise<ProfilePostDetail> {
  const response = await requestPosts(username, `/${encodeURIComponent(postId)}`, authenticated, signal);
  if (response.status === 404) throw new PostUnavailable("This post is unavailable.");
  const data = await response.json().catch(() => null) as {
    post?: ProfilePostDetail;
    code?: string;
    message?: string;
    visibility?: PostVisibility;
    publicPreview?: string;
    membershipPlan?: ProfilePostDetail["membershipPlan"];
    profileId?: string;
  } | null;
  if (response.status === 403 && data?.code === "POST_LOCKED" && data.profileId) {
    // Returning a redacted value also replaces any previously cached media
    // when a viewer loses access while this post is open.
    return {
      postId,
      profileId: data.profileId,
      visibility: data.visibility,
      publicPreview: data.publicPreview,
      membershipPlan: data.membershipPlan,
      locked: true,
      status: "READY",
      caption: "",
      createdAt: "",
      mediaCount: 0,
      media: [],
      liked: false,
      likeCount: 0,
    };
  }
  checkPostAccess(response);
  if (!response.ok || !data?.post) throw new Error("Could not load this post.");

  return data.post;
}

export async function setPostLike(username: string, postId: string, liked: boolean) {
  const idToken = await getCurrentIdToken();
  const response = await fetch(
    `${apiBaseUrl}/profiles/${encodeURIComponent(username)}/posts/${encodeURIComponent(postId)}/like`,
    {
      method: liked ? "POST" : "DELETE",
      headers: { authorization: `Bearer ${idToken}` },
    },
  );
  const data = await response.json() as { liked?: boolean; likeCount?: number };
  if (!response.ok || typeof data.liked !== "boolean" || typeof data.likeCount !== "number") {
    throw new Error("Could not update like.");
  }
  return { liked: data.liked, likeCount: data.likeCount };
}

export class MissingDeletionReceipt extends Error {
  constructor() {
    super("Post not found. This doesn’t confirm deletion. Keep the post reference for support.");
  }
}

export async function deletePost({
  deleteMode = "soft",
  post,
  username,
}: {
  deleteMode?: "soft" | "force";
  post: Pick<ProfilePostDetail, "postId" | "profileId">;
  username: string;
}) {
  const idToken = await getCurrentIdToken();
  const query = deleteMode === "force" ? "?deleteMode=force" : "";
  // Persist before sending. If the tab closes after withdrawal, the owner
  // may no longer be able to find this post to check or finish deletion.
  if (deleteMode === "force") recordMediaDeletion(post.profileId, post.postId, "unconfirmed");
  const response = await fetch(
    `${apiBaseUrl}/profiles/${encodeURIComponent(username)}/posts/${encodeURIComponent(post.postId)}${query}`,
    {
      method: "DELETE",
      signal: AbortSignal.timeout(30_000),
      headers: { authorization: `Bearer ${idToken}` },
    },
  );

  if (deleteMode === "soft" && response.ok) return { incomplete: false };
  if (deleteMode === "force" && response.status === 404) throw new MissingDeletionReceipt();
  const data = await response.json().catch(() => null) as {
    message?: string; code?: string; postId?: string; deleteMode?: string;
  } | null;
  const receipt = data?.deleteMode === "force" && data.postId === post.postId;
  if (deleteMode === "force" && receipt && response.status === 503 && data.code === "MEDIA_DELETE_INCOMPLETE") {
    recordMediaDeletion(post.profileId, post.postId, "incomplete");
    return { incomplete: true };
  }
  if (!response.ok) throw new Error(data?.message ?? "Could not delete post.");
  if (deleteMode === "force") {
    if (response.status !== 200 || !receipt) throw new Error("Could not confirm permanent deletion.");
    recordMediaDeletion(post.profileId, post.postId, "clear");
  }
  return { incomplete: false };
}
