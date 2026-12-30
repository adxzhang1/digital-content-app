import { DeleteObjectsCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { s3Client } from "./s3.js";

type Media = {
  type?: unknown;
  originalKey?: unknown;
  inputKey?: unknown;
  processedKey?: unknown;
  playlistKey?: unknown;
  thumbnailKey?: unknown;
  hlsPrefix?: unknown;
  previewImage?: { key?: unknown };
  gridPreview?: { key?: unknown };
};

// Older soft deletion also accepted processing or failed rows. A video job's
// input, ID, thumbnail and HLS paths exist *before* the job completes. Only
// published images or a generated poster preview prove completion here.
export function legacyPublishedMedia(media: unknown) {
  return Array.isArray(media) && media.length > 0 && media.every((item: Media) =>
    item?.type === "IMAGE" ? !!item.processedKey :
      item?.type === "VIDEO" && !!(item.previewImage?.key || item.gridPreview?.key));
}

function mediaLocations(profileId: string, postId: string, media: unknown) {
  // Old finalize requests supplied their own keys. Never grant a post owner
  // deletion of another post or an arbitrary bucket prefix through metadata.
  if (!Array.isArray(media) || !media.length) throw new Error("Missing post media.");
  const roots = ["original", "original-v2", "input-v2", "processed", "processed/images-v2"]
    .map(root => `posts/${root}/${profileId}/${postId}/`);
  const validate = (key: unknown) => {
    if (typeof key !== "string" || !roots.some(root => key.startsWith(root)) ||
        !key.split("/").every(segment => /^[\w.-]+$/.test(segment) && segment !== "." && segment !== "..")) {
      throw new Error("Invalid post media location.");
    }
    return key;
  };
  const keys = new Set<string>();
  const streams = new Set<string>();
  for (const item of media as Media[]) {
    const video = item.type === "VIDEO" || item.playlistKey !== undefined || item.hlsPrefix !== undefined;
    if (video) {
      const base = item.hlsPrefix;
      if (typeof base !== "string" || !base.endsWith("/hls") || !base.startsWith(`posts/processed/${profileId}/${postId}/`)) {
        throw new Error("Missing video output location.");
      }
      streams.add(validate(base) + "/");
    } else {
      keys.add(validate(item.processedKey));
    }
    for (const key of [item.originalKey, item.inputKey, item.playlistKey, item.thumbnailKey,
      item.previewImage?.key, item.gridPreview?.key]) {
      if (key !== undefined) keys.add(validate(key));
    }
  }
  return { keys, streams };
}

export async function deletePostMedia(bucket: string, profileId: string, postId: string, media: unknown) {
  const { keys, streams } = mediaLocations(profileId, postId, media);

  async function remove(batch: string[]) {
    if (!batch.length) return;
    const result = await s3Client.send(new DeleteObjectsCommand({
      Bucket: bucket, Delete: { Objects: batch.map(Key => ({ Key })), Quiet: true }
    }));
    // DeleteObjects can succeed at HTTP level with individual failures.
    if (result.Errors?.length) throw new Error("Incomplete post media removal.");
  }

  for (const prefix of streams) {
    let token: string | undefined;
    do {
      const page = await s3Client.send(new ListObjectsV2Command({
        Bucket: bucket, Prefix: prefix, ContinuationToken: token, MaxKeys: 1000
      }));
      const next = page.NextContinuationToken;
      if (page.IsTruncated && (!next || token === next)) throw new Error("Incomplete video listing.");
      const segments = (page.Contents ?? []).map(({ Key }) => {
        if (!Key?.startsWith(prefix)) throw new Error("Invalid video object.");
        keys.delete(Key);
        return Key;
      });
      await remove(segments);
      token = next;
    } while (token);
  }
  const files = [...keys];
  for (let index = 0; index < files.length; index += 1000) {
    await remove(files.slice(index, index + 1000));
  }
}
