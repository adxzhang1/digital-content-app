import type { ProfilePostSummary } from "./profile-data";

// Group requests from one grid without waiting for scrolling to stop.
export function createThumbnailBatch(
  load: (ids: string[]) => Promise<Map<string, string>>
) {
  const inFlight = new Map<string, Promise<string | undefined>>();
  let pending = new Map<string, (url?: string) => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function flush() {
    const batch = pending;
    pending = new Map();
    clearTimeout(timer);
    timer = undefined;

    const urls = await load([...batch.keys()]).catch(() => undefined);
    for (const [id, resolve] of batch) {
      inFlight.delete(id);
      resolve(urls?.get(id));
    }
  }

  return (id: string) => {
    const existing = inFlight.get(id);
    if (existing) return existing;

    const result = new Promise<string | undefined>(resolve => pending.set(id, resolve));
    inFlight.set(id, result);
    timer ??= setTimeout(flush, 50);
    if (pending.size === 24) void flush();
    return result;
  };
}

// Keep the grid and feed on the same cached preview URLs.
export function replaceThumbnails(posts: ProfilePostSummary[], urls: Map<string, string>) {
  return posts.map((post) => {
    const url = urls.get(post.postId);
    if (!url || !post.thumbnail || url === post.thumbnail.url) return post;
    return { ...post, thumbnail: { ...post.thumbnail, url } };
  });
}
