import { allowsPublicPreview, previewLimit } from "@digital-content/core/posts";
import { z } from "zod";

export const publicPreviewSchema = z.string()
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, "Public preview must be a single line without control characters.")
  .trim()
  // Match HTML input.maxLength, including supplementary characters.
  .refine(text => text.length <= previewLimit, `Public preview must be at most ${previewLimit} characters.`);

// Only an explicit public line on a recognized exclusive audience is safe
// to disclose. Never derive this value from a caption or media metadata.
export function publicPreviewOf(post: Record<string, unknown>) {
  if (!allowsPublicPreview(post.visibility) || typeof post.publicPreview !== "string") return;
  return publicPreviewSchema.safeParse(post.publicPreview).data || undefined;
}
