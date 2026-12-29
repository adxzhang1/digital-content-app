import type { PreviewImage } from "./preview-image.js";

type StoredMedia = {
  mediaId?: string;
  position?: number;
  type?: "IMAGE" | "VIDEO";
  width?: number;
  height?: number;
  previewImage?: PreviewImage;
  gridPreview?: PreviewImage;
  thumbnailKey?: string;
  processedKey?: string;
};

// Position zero is the creator's cover. Older albums may have no positions.
// Keep the chosen preview's dimensions with its key, even on legacy records.
export function postCover(media: unknown) {
  if (!Array.isArray(media)) return;
  const items = media as StoredMedia[];
  const cover = items.find(item => item?.position === 0) ?? items[0];
  if (!cover) return;
  const preview = [cover.previewImage, cover.gridPreview].find(image => image?.key);
  return {
    mediaId: String(cover.mediaId),
    position: Number(cover.position ?? 0),
    type: cover.type === "VIDEO" ? "VIDEO" : "IMAGE",
    key: preview?.key || cover.thumbnailKey || cover.processedKey,
    width: Number(preview?.width ?? cover.width ?? 0),
    height: Number(preview?.height ?? cover.height ?? 0)
  };
}
