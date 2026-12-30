import type { HlsConfig, Loader, LoaderCallbacks, LoaderConfiguration, LoaderContext } from "hls.js";

const fields = ["Policy", "Signature", "Key-Pair-Id"] as const;

function stripSignature(url: URL) {
  for (const field of fields) {
    url.searchParams.delete(field);
    url.searchParams.delete("Hls-" + field);
  }
  return url;
}

// Non-signing parameters may select a different stream.
export function playbackResource(manifest: string) {
  return stripSignature(new URL(manifest)).href;
}

export function authorizeRequest(request: string, manifest: URL) {
  const folder = new URL(".", manifest);
  const url = new URL(request, manifest);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.origin !== folder.origin ||
    !url.pathname.startsWith(folder.pathname) ||
    url.username || url.password ||
    /%(?:2e|2f|5c|25)/i.test(url.pathname)
  ) {
    throw new Error("Request outside the playback folder");
  }

  stripSignature(url);
  for (const field of fields) {
    const value = manifest.searchParams.get(field);
    if (!value) throw new Error("Missing playback signature");
    url.searchParams.set(field, value);
    // CloudFront consumes the standard fields before forwarding playlists.
    if (url.pathname.endsWith(".m3u8")) url.searchParams.set("Hls-" + field, value);
  }
  return url.href;
}

// One closure per player. Never share credentials across posts or mounted players.
export function createPlaybackLoader(
  DefaultLoader: HlsConfig["loader"],
  initialUrl: string,
  renew: () => Promise<string>,
  signal: AbortSignal,
  onDenied: () => void,
) {
  const resource = playbackResource(initialUrl);
  let current = new URL(initialUrl);
  let pending: Promise<void> | undefined;
  let denied = false;

  function update(url: string) {
    if (signal.aborted || playbackResource(url) !== resource) return false;
    if (url !== current.href) current = new URL(url);
    return true;
  }

  async function refresh(sent: URL) {
    // A proactive update may already have replaced this request's credentials.
    if (current !== sent) return;
    pending ??= renew().then((url) => {
      if (current === sent && !update(url)) throw new Error("Playback source changed");
    }).finally(() => { pending = undefined; });
    await pending;
  }

  class PlaybackLoader implements Loader<LoaderContext> {
    private inner: Loader<LoaderContext>;
    private config: HlsConfig;
    private stopped = false;
    private sent = current;
    readonly stats: Loader<LoaderContext>["stats"];

    constructor(config: HlsConfig) {
      this.config = {
        ...config,
        xhrSetup: (xhr, url) => {
          if (this.stopped || signal.aborted || denied) throw new Error("Playback stopped");
          this.sent = current;
          xhr.open("GET", authorizeRequest(url, current), true);
        },
      };
      this.inner = new DefaultLoader(this.config);
      this.stats = this.inner.stats;
    }

    get context() { return this.inner.context; }
    getCacheAge() { return this.inner.getCacheAge?.() ?? null; }
    getResponseHeader(name: string) { return this.inner.getResponseHeader?.(name) ?? null; }
    abort() { this.stopped = true; this.inner.abort(); }
    destroy() { this.stopped = true; this.inner.destroy(); }

    load(context: LoaderContext, config: LoaderConfiguration, callbacks: LoaderCallbacks<LoaderContext>) {
      let retried = false;
      const onError: typeof callbacks.onError = async (...args) => {
        if (this.stopped || signal.aborted || denied) return;
        if (args[0].code !== 403) {
          callbacks.onError(...args);
          return;
        }

        if (!retried) {
          retried = true;
          try {
            await refresh(this.sent);
            if (this.stopped || signal.aborted || denied) return;
            // hls.js loaders are single-use. Fragments retain the stats reference.
            this.inner.destroy();
            this.inner = new DefaultLoader(this.config);
            Object.assign(this.stats, this.inner.stats);
            this.inner.stats = this.stats;
            this.inner.load(context, config, { ...callbacks, onError });
            return;
          } catch {
            // Fall through to the original failure if access could not be renewed.
          }
        }

        if (this.stopped || signal.aborted || denied) return;
        denied = true;
        callbacks.onError(...args);
        onDenied();
      };
      this.inner.load(context, config, { ...callbacks, onError });
    }
  }

  return { loader: PlaybackLoader, update };
}
