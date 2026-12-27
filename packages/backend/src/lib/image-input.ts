import sharp from "sharp";
import { maxImageBytes } from "./upload-quota.js";

export async function imageInput(input: Uint8Array) {
  if (!input.length || input.length > maxImageBytes) throw new Error("Invalid image size.");
  // Bound decoded dimensions independently of the compressed upload size.
  const source = sharp(input, { limitInputPixels: 55_000_000 });
  const info = await source.metadata();
  if (!["jpeg", "png", "webp"].includes(info.format)) {
    throw new Error("Unsupported image format.");
  }
  return { source, info };
}
