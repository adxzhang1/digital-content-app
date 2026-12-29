// The picker and upload endpoints must agree on which files fit one post.
export const imageTypes = ["image/jpeg", "image/png", "image/webp"] as const;
export const videoTypes = ["video/mp4", "video/quicktime", "video/webm"] as const;
export type MediaContentType = typeof imageTypes[number] | typeof videoTypes[number];

export const maxImageBytes = 10 * 1024 * 1024;
export const maxVideoBytes = 50 * 1024 * 1024;
export const maxVideoSeconds = 180;
export const maxPhotosPerPost = 10;

export function isImageType(value: string): value is typeof imageTypes[number] {
  return imageTypes.some(type => type === value);
}
