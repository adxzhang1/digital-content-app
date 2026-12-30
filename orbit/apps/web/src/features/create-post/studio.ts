import { allowsPublicPreview, type PostVisibility, type PublishAudience } from "@digital-content/core/posts";
import type { ProfilePostSummary } from "../profile/profile-data";

export const audiences: Record<PostVisibility, string> = {
  PUBLIC: "Public",
  FOLLOWERS: "Followers",
  MEMBERS: "Members",
  SIGNED_IN: "Signed in",
};

export type LibraryFilter = PostVisibility | "ALL";
export type LibraryOrder = "newest" | "likes" | "comments";

export function canPublish(audience: PublishAudience, paymentsReady: boolean) {
  return audience === "PUBLIC" || audience === "FOLLOWERS" ||
    (audience === "MEMBERS" && paymentsReady);
}

// Previews are always authored separately. Never substitute caption text.
export function previewFor(audience: PostVisibility | undefined, text?: string) {
  return allowsPublicPreview(audience) ? text?.trim() || undefined : undefined;
}

// Filter only explicitly loaded pages. Never enumerate a creator's entire
// publishing history just to render the Studio landing screen.
export function visiblePosts(
  posts: ProfilePostSummary[],
  filter: LibraryFilter,
  order: LibraryOrder,
  search: string,
) {
  const term = search.trim().toLowerCase();
  const result = posts.filter(post =>
    (filter === "ALL" || (post.visibility ?? "SIGNED_IN") === filter) &&
    (!term || post.caption.toLowerCase().includes(term) || post.publicPreview?.toLowerCase().includes(term))
  );
  if (order === "likes") return result.sort((a, b) => b.likeCount - a.likeCount);
  if (order === "comments") {
    return result.sort((a, b) => (b.commentCount ?? 0) - (a.commentCount ?? 0));
  }
  return result;
}
