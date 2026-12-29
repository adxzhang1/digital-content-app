import { imageTypes, maxImageBytes, maxPhotosPerPost, maxVideoBytes, videoTypes } from "@digital-content/core/media";

export const acceptedTypes: readonly string[] = [...imageTypes, ...videoTypes];
export const photoLimit = `${maxImageBytes / 1024 ** 2} MB`;
export const videoLimit = `${maxVideoBytes / 1024 ** 2} MB`;

export function mediaError(files: File[]) {
  if (!files.length) return "Add a photo or video first.";
  if (files.some((file) => !acceptedTypes.includes(file.type)))
    return "Choose JPEG, PNG, WebP, MP4, MOV or WebM files.";
  if (files.some((file) => !file.size))
    return "Empty files can’t be published.";
  if (files.some((file) => file.type.startsWith("image/") && file.size > maxImageBytes))
    return `Choose photos up to ${photoLimit} each.`;
  if (files.some((file) => file.type.startsWith("video/"))) {
    if (files.length !== 1)
      return "A video must be the only item. Remove the other media first.";
    if (files[0].size > maxVideoBytes) return `Choose a video up to ${videoLimit}.`;
  }
  if (files.length > maxPhotosPerPost) return `A post can contain up to ${maxPhotosPerPost} photos.`;
  return "";
}

// Keep the phone responsive while uploading a carousel. The signed upload
// parameters are positional, so each worker must retain the original index.
export async function uploadInBatches(
  files: File[],
  signal: AbortSignal,
  upload: (file: File, index: number) => Promise<void>,
) {
  let next = 0;
  async function work() {
    while (next < files.length) {
      signal.throwIfAborted();
      const index = next++;
      await upload(files[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, files.length) }, work));
}

export function moveMedia<T>(items: T[], from: number, to: number) {
  if (
    from === to ||
    from < 0 ||
    to < 0 ||
    from >= items.length ||
    to >= items.length
  )
    return items;
  const next = [...items];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
