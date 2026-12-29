import { recordIdPattern } from "@digital-content/core/ids";
import { maxPhotosPerPost } from "@digital-content/core/media";
import { getMediaSigningConfig } from "./media-config.js";
import type { Post } from "./moderation.js";
import { toPostResponse } from "./posts.js";

// Take assets only from this post's processed output. Original objects,
// input snapshots and arbitrary CloudFront paths must never be signed.
export function reviewAssets(post: Post) {
  const items = post.media ?? [];
  if (!items.length || items.length > maxPhotosPerPost) return [];
  const path = post.profileId + "/" + post.postId + "/";
  const output = [];
  for (const [position, item] of items.entries()) {
    if (item.position !== position || typeof item.mediaId !== "string" ||
        !recordIdPattern.test(item.mediaId)) return [];
    const base = "posts/processed/" + path + position + "-" + item.mediaId;
    const media = { position, mediaId: item.mediaId };
    if (item.type === "VIDEO" && items.length === 1 && item.hlsPrefix === base + "/hls" &&
        item.playlistKey === base + "/hls/master.m3u8") {
      output.push({
        ...media, type: "VIDEO" as const, hlsPrefix: item.hlsPrefix, playlistKey: item.playlistKey,
        thumbnailKey: item.thumbnailKey === base + "/thumbnail.0000000.jpg" ? item.thumbnailKey : undefined
      });
    } else if (item.type === "IMAGE" && typeof item.processedKey === "string") {
      // Earlier image publications used the exact position-mediaId.jpg
      // path beside the video's output directory, without a batch folder.
      const legacy = item.processedKey === base + ".jpg";
      const prefix = "posts/processed/images-v2/" + path;
      const suffix = item.processedKey.slice(prefix.length);
      const batch = item.processedKey.startsWith(prefix) && /^[A-Za-z0-9_-]+\/[0-9]\.jpg$/.test(suffix) &&
        suffix.endsWith("/" + position + ".jpg");
      if (!legacy && !batch) return [];
      output.push({ ...media, type: "IMAGE" as const, processedKey: item.processedKey });
    } else return [];
  }
  return output;
}

export async function signReviewMedia(post: Post) {
  const items = reviewAssets(post);
  if (!items.length) return [];
  const { media } = await toPostResponse({ ...post, media: items }, {
    ...getMediaSigningConfig(), expiresInSeconds: 300
  });
  return media.map((item, index) => ({
    type: items[index].type, url: item.url, hlsUrl: item.sources?.hls?.url
  }));
}
