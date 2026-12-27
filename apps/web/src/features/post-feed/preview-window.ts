import type { ProfilePostSummary } from "../profile/profile-data";

export const previewWindow = { behind: 1, ahead: 2 } as const;

// Nearby videos also need their manifest. Farther rows can use just the
// summary image unless it is missing or expired. Visit nearest rows first.
export function previewQueries<T extends ProfilePostSummary>(
  posts: T[],
  active: number,
  expired: (url: string) => boolean,
) {
  const queries: { post: T; fetchDetail: boolean }[] = [];
  if (active < 0 || active >= posts.length) return queries;
  const start = Math.max(0, active - previewWindow.behind);
  const end = Math.min(posts.length - 1, active + previewWindow.ahead);
  for (let index = start; index <= end; index++) {
    if (index === active) continue;
    const distance = Math.abs(index - active);
    const post = posts[index];
    if (!post || post.locked) continue;
    const preview = post.thumbnail;
    const needsPreview = !preview?.url || expired(preview.url);
    if (distance === 1 || needsPreview) {
      queries.push({
        post,
        fetchDetail: needsPreview || preview?.type === "VIDEO",
      });
    }
  }
  return queries;
}
