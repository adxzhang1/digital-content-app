import type { ProfilePostSummary } from "../profile/profile-data";

export const audiences = {
  PUBLIC: "Public",
  FOLLOWERS: "Followers",
  MEMBERS: "Members",
  SIGNED_IN: "Signed in",
};

export type PublishAudience = Exclude<keyof typeof audiences, "SIGNED_IN">;
export type LibraryFilter = keyof typeof audiences | "ALL";
export type LibraryOrder = "newest" | "likes" | "comments";

export function canPublish(audience: PublishAudience, paymentsReady: boolean) {
  return audience === "PUBLIC" || audience === "FOLLOWERS" ||
    (audience === "MEMBERS" && paymentsReady);
}

export const previewLimit = 100;

export function allowsPublicPreview(audience: ProfilePostSummary["visibility"]) {
  return audience === "FOLLOWERS" || audience === "MEMBERS";
}

// Previews are always authored separately. Never substitute caption text.
export function previewFor(audience: ProfilePostSummary["visibility"], text?: string) {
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
