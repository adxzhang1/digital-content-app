import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import type { MediaContentType } from "@digital-content/core/media";
import { requireEnv } from "./env.js";
import { s3Client } from "./s3.js";

const bucket = requireEnv("MEDIA_BUCKET_NAME");

export const extensionByContentType = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm"
} satisfies Record<MediaContentType, string>;

// Call only after the quota transaction succeeds. S3 enforces the reserved
// size and content type for both avatars and posts.
export function signUpload(key: string, contentType: MediaContentType, sizeBytes: number) {
  return createPresignedPost(s3Client, {
    Bucket: bucket,
    Key: key,
    Conditions: [
      ["content-length-range", 1, sizeBytes],
      ["eq", "$Content-Type", contentType]
    ],
    Fields: { "Content-Type": contentType },
    Expires: 900
  });
}
