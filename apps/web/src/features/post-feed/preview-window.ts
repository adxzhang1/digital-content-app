import type { ProfilePostSummary } from "../profile/profile-data";

// Give each preview two full swipes to load before it enters the viewport.
export const previewRadius = 3;

// Nearby videos also need their manifest. Farther rows can use just the
// summary image unless it is missing or expired. Visit nearest rows first.
export function previewQueries<T extends ProfilePostSummary>(
  posts: T[],
  active: number,
  expired: (url: string) => boolean,
) {
  const queries: { post: T; fetchDetail: boolean }[] = [];
  if (active < 0 || active >= posts.length) return queries;
  for (let distance = 1; distance <= previewRadius; distance++) {
    for (const index of [active - distance, active + distance]) {
      const post = posts[index];
      if (!post) continue;
      const preview = post.thumbnail;
      const needsPreview = !preview?.url || expired(preview.url);
      if (distance === 1 || needsPreview) {
        queries.push({
          post,
          fetchDetail: needsPreview || preview?.type === "VIDEO",
        });
      }
    }
  }
  return queries;
}
