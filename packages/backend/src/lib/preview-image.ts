import { PutObjectCommand } from "@aws-sdk/client-s3";
import sharp from "sharp";
import { s3Client } from "./s3.js";

export type PreviewImage = { key: string; width: number; height: number };

// The feed also shows this image while loading the full photo or video.
// Keep its framing intact and let the grid crop it with object-fit.
export function renderPreviewImage(image: Uint8Array) {
  return sharp(image)
    .rotate()
    .resize({ width: 600, height: 600, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 74 })
    .toBuffer({ resolveWithObject: true });
}

export async function savePreviewImage(
  bucket: string,
  sourceKey: string,
  image: Uint8Array
): Promise<PreviewImage> {
  const { data, info } = await renderPreviewImage(image);
  const key = sourceKey.replace(/\.jpg$/, "") + "-preview.webp";
  await s3Client.send(new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: data,
    ContentType: "image/webp"
  }));
  return { key, width: info.width, height: info.height };
}
