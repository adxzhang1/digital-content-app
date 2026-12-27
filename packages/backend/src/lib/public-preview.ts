import { z } from "zod";

export const publicPreviewSchema = z.string()
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, "Public preview must be a single line without control characters.")
  .trim()
  // Match HTML input.maxLength, including supplementary characters.
  .refine(text => text.length <= 100, "Public preview must be at most 100 characters.");

export function supportsPublicPreview(visibility: unknown) {
  return visibility === "FOLLOWERS" || visibility === "MEMBERS";
}

// Only an explicit public line on a recognized exclusive audience is safe
// to disclose. Never derive this value from a caption or media metadata.
export function publicPreviewOf(post: Record<string, unknown>) {
  if (!supportsPublicPreview(post.visibility) || typeof post.publicPreview !== "string") return;
  return publicPreviewSchema.safeParse(post.publicPreview).data || undefined;
}
