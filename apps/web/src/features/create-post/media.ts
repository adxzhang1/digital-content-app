export const acceptedTypes = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "video/mp4",
  "video/quicktime",
  "video/webm",
];

export const maxPhotoBytes = 10 * 1024 * 1024;
export const maxVideoSeconds = 180;

export function mediaError(files: File[]) {
  if (!files.length) return "Add a photo or video first.";
  if (files.some((file) => !acceptedTypes.includes(file.type)))
    return "Choose JPEG, PNG, WebP, MP4, MOV or WebM files.";
  if (files.some((file) => !file.size))
    return "Empty files can’t be published.";
  if (files.some((file) => file.type.startsWith("image/") && file.size > maxPhotoBytes))
    return "Choose photos up to 10 MB each.";
  if (files.some((file) => file.type.startsWith("video/"))) {
    if (files.length !== 1)
      return "A video must be the only item. Remove the other media first.";
    if (files[0].size > 50 * 1024 * 1024) return "Choose a video up to 50 MB.";
  }
  if (files.length > 10) return "A post can contain up to 10 photos.";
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
