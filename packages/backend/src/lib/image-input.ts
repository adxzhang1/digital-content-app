import { GetObjectCommand } from "@aws-sdk/client-s3";
import { maxImageBytes } from "@digital-content/core/media";
import sharp from "sharp";
import { s3Client } from "./s3.js";

export async function loadImage(bucket: string, key: string, sizeError = "Invalid image size.") {
  const original = await s3Client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  // Reject oversized objects before buffering. Some responses omit the length.
  if (!original.Body || (original.ContentLength ?? 0) > maxImageBytes) {
    throw new Error(sizeError);
  }
  const input = await original.Body.transformToByteArray();
  if (!input.length || input.length > maxImageBytes) throw new Error("Invalid image size.");
  // Bound decoded dimensions independently of the compressed upload size.
  const source = sharp(input, { limitInputPixels: 55_000_000 });
  const info = await source.metadata();
  if (!["jpeg", "png", "webp"].includes(info.format)) {
    throw new Error("Unsupported image format.");
  }
  return { source, info };
}
