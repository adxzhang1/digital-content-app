import type { ProfilePostSummary } from "./profile-data";

// Group requests from one grid without waiting for scrolling to stop.
export function createThumbnailBatch(
  load: (ids: string[]) => Promise<Map<string, string>>
) {
  type Resolve = (url?: string) => void;
  let pending = new Map<string, Resolve[]>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function flush() {
    const batch = pending;
    pending = new Map();
    clearTimeout(timer);
    timer = undefined;

    const urls = await load([...batch.keys()]).catch(() => undefined);
    for (const [id, listeners] of batch) {
      for (const resolve of listeners) resolve(urls?.get(id));
    }
  }

  return (id: string) => new Promise<string | undefined>((resolve) => {
    const listeners = pending.get(id) ?? [];
    listeners.push(resolve);
    pending.set(id, listeners);
    timer ??= setTimeout(flush, 50);
    if (pending.size === 24) void flush();
  });
}

// Keep the grid and feed on the same cached preview URLs.
export function replaceThumbnails(posts: ProfilePostSummary[], urls: Map<string, string>) {
  return posts.map((post) => {
    const url = urls.get(post.postId);
    if (!url || !post.thumbnail || url === post.thumbnail.url) return post;
    return { ...post, thumbnail: { ...post.thumbnail, url } };
  });
}
