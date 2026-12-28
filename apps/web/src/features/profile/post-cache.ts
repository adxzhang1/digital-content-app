import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import type { ProfilePostDetail, ProfilePostSummary } from "./profile-data";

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

export type PostsPage = {
  posts: ProfilePostSummary[];
  nextCursor?: string;
};

export const postsPageKey = (username: string, userId?: string) => [
  ...profilePostsQueryKey(username),
  "pages",
  userId ?? null,
];

export class PostAccessDenied extends Error {
  constructor() {
    super("Couldn’t verify your access to posts. Try again or sign in again.");
  }
}

// A rejected session affects every previously authorized creator. Keep
// mounted lists in an empty, retryable error state. Invalidation alone would
// display stale media, and resetting active queries would immediately retry.
export function denyViewerPosts(client: QueryClient, userId: string, error: PostAccessDenied) {
  for (const query of client.getQueryCache().getAll()) {
    const [root, key, , viewer] = query.queryKey;
    if (!(root === "feed" && key === userId) &&
        !((root === "profile-posts" || root === "post-detail") && viewer === userId)) continue;
    if (!query.getObserversCount()) {
      client.getQueryCache().remove(query);
      continue;
    }
    void query.cancel({ silent: true });
    query.setState({
      data: undefined, dataUpdatedAt: 0, status: "error", error, errorUpdatedAt: Date.now(),
      fetchStatus: "idle", fetchMeta: null,
    });
  }
}

type Post = ProfilePostSummary | ProfilePostDetail;
type Timeline = InfiniteData<{ posts: Post[] }>;
type Revocation =
  | { kind: "unfollow"; profileId: string }
  | ({ kind: "locked" } & Pick<ProfilePostSummary, "profileId" | "postId" | "visibility" | "publicPreview" | "membershipPlan">)
  | { kind: "deleted"; postId: string }
  | { kind: "recheck"; postId: string };

// Invalidation alone leaves the old data visible while fetching, or indefinitely
// on a network error. Strip the affected records first. A paid member may still
// qualify after unfollowing, but only an authorized response can restore access.
export function revokePostAccess(
  client: QueryClient,
  username: string,
  userId: string | undefined,
  change: Revocation,
) {
  const viewer = userId ?? null;
  function matches(post: Post) {
    if (change.kind === "deleted" || change.kind === "recheck") return post.postId === change.postId;
    if (post.profileId !== change.profileId) return false;
    if (change.kind === "unfollow") return post.visibility === "FOLLOWERS";
    // A membership also grants followers-only access. A follower lock rules
    // out both grants, while a membership lock leaves the follow unknown.
    return post.postId === change.postId ||
      ((change.visibility === "MEMBERS" || change.visibility === "FOLLOWERS") &&
       (post.visibility === "MEMBERS" || post.visibility === "FOLLOWERS")) ||
      (change.visibility !== undefined && post.visibility === change.visibility);
  }
  const affected = new Set<string>();
  const redact = (post: Post) => ({
    ...post,
    checkFollowerAccess: !!userId && (change.kind === "recheck" ||
      (change.kind === "locked" && change.visibility === "MEMBERS" && post.postId !== change.postId &&
       post.visibility === "FOLLOWERS" && (!post.locked || post.checkFollowerAccess))),
    ...(change.kind === "recheck" && { publicPreview: undefined }),
    ...(change.kind === "locked" && post.postId === change.postId && {
      visibility: change.visibility ?? post.visibility,
      publicPreview: change.publicPreview, membershipPlan: change.membershipPlan,
    }),
    locked: true,
    caption: "",
    likeCount: 0,
    commentCount: 0,
    ...("thumbnail" in post && { thumbnail: null }),
    ...("media" in post && { media: [], liked: false, saved: false }),
  });

  for (const prefix of [postsPageKey(username, userId), ["feed", viewer]]) {
    for (const [key, data] of client.getQueriesData<Timeline>({ queryKey: prefix })) {
      if (!data?.pages.some(page => page.posts.some(matches))) continue;
      void client.cancelQueries({ queryKey: key, exact: true });
      client.setQueryData<Timeline>(key, {
        ...data,
        pages: data.pages.map(page => ({
          ...page,
          posts: change.kind === "deleted"
            ? page.posts.filter(post => !matches(post))
            : page.posts.map(post => {
              if (!matches(post)) return post;
              affected.add(post.postId);
              return redact(post);
            }),
        })),
      });
    }
  }
  if (change.kind !== "deleted") {
    const details = client.getQueriesData<ProfilePostDetail>({ queryKey: [...postDetailQueryRoot, username] });
    for (const [key, post] of details) {
      if (key.at(-1) !== viewer || !(post ? matches(post) : affected.has(String(key[2])))) continue;
      // A 403 returns its own redacted detail. Don't cancel that response.
      if (change.kind === "locked" && key[2] === change.postId) continue;
      void client.cancelQueries({ queryKey: key, exact: true });
      const safe = post && redact(post);
      if (safe) client.setQueryData(key, safe);
      // A denied discussion read cannot tell a new lock from a removal.
      // Discard any pre-denial request, then recheck only the active detail.
      if (safe?.checkFollowerAccess || change.kind === "recheck") {
        void client.invalidateQueries({ queryKey: key, exact: true }, { cancelRefetch: false });
      }
    }
  }
  // Saved thumbnails live outside the profile and feed caches.
  if (userId) client.removeQueries({ queryKey: ["social", userId, "saved"], type: "inactive" });
}

// Restore only the selected post from its new response, without replaying
// entire profile and feed pages to check a single grant.
export function restoreCheckedPost(client: QueryClient, username: string, userId: string, detail: ProfilePostDetail) {
  if (detail.locked || detail.checkFollowerAccess) return;
  // Ordinary media renewals have no redactions to repair. A cold detail
  // lookup can still be serving a provisionally hidden entry in a list.
  const previous = client.getQueryData<ProfilePostDetail>([...postDetailQueryKey(username, detail.postId), userId]);
  if (previous && !previous.locked && !previous.checkFollowerAccess) return;
  const pending = (post: Post) => post.checkFollowerAccess && post.postId === detail.postId &&
    post.profileId === detail.profileId;
  for (const prefix of [postsPageKey(username, userId), ["feed", userId]]) {
    client.setQueriesData<Timeline>({ queryKey: prefix }, data => {
      if (!data?.pages.some(page => page.posts.some(pending))) return;
      return {
        ...data,
        pages: data.pages.map(page => ({
          ...page,
          posts: page.posts.map(post => !pending(post) ? post : {
            ...post, locked: false, checkFollowerAccess: false,
            visibility: detail.visibility, publicPreview: detail.publicPreview, membershipPlan: detail.membershipPlan,
            caption: detail.caption, likeCount: detail.likeCount, commentCount: detail.commentCount,
            ...("thumbnail" in post && { thumbnail: detail.media[0] ?? null }),
            // Detail responses omit bookmarks. Let the active rail check
            // the current flag instead of treating a redaction as unsaved.
            ...("media" in post && { media: detail.media, liked: detail.liked, saved: undefined }),
          }),
        })),
      };
    });
  }
}
