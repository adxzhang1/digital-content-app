export const acceptedTypes = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "video/mp4",
  "video/quicktime",
  "video/webm",
];

export function mediaError(files: File[]) {
  if (!files.length) return "Add a photo or video first.";
  if (files.some((file) => !acceptedTypes.includes(file.type)))
    return "Choose JPEG, PNG, WebP, MP4, MOV or WebM files.";
  if (files.some((file) => !file.size))
    return "Empty files can’t be published.";
  if (files.some((file) => file.type.startsWith("video/"))) {
    if (files.length !== 1)
      return "A video must be the only item. Remove the other media first.";
    if (files[0].size > 50 * 1024 * 1024) return "Choose a video up to 50 MB.";
  }
  if (files.length > 10) return "A post can contain up to 10 photos.";
  return "";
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
