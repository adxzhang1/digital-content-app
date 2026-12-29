export const publishAudiences = ["PUBLIC", "FOLLOWERS", "MEMBERS"] as const;
export type PublishAudience = typeof publishAudiences[number];
// Older posts can still be read. New posts always have an explicit audience.
export type PostVisibility = PublishAudience | "SIGNED_IN";

export const captionLimit = 2200;
export const previewLimit = 100;
export const commentLimit = 500;

export function allowsPublicPreview(visibility: unknown) {
  return visibility === "FOLLOWERS" || visibility === "MEMBERS";
}
