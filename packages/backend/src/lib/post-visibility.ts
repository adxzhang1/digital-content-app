export const publishAudiences = ["PUBLIC", "FOLLOWERS", "MEMBERS"] as const;
export type PostVisibility = typeof publishAudiences[number] | "SIGNED_IN";

// Existing posts predate audience controls. An unexpected stored value must
// never fall back to PUBLIC, or even to the broader legacy audience.
export function visibilityOf(post: Record<string, unknown>): PostVisibility {
  const value = post.visibility;
  if (value === undefined || value === "SIGNED_IN") return "SIGNED_IN";
  if (value === "PUBLIC" || value === "FOLLOWERS") return value;
  return "MEMBERS";
}
