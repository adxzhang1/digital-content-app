import type { ProfilePostDetail, ProfilePostSummary } from "./profile-data";

type MediaData = ProfilePostSummary[] | ProfilePostDetail | undefined;

function expiresAt(url?: string) {
  if (!url) return Infinity;

  try {
    const params = new URL(url).searchParams;
    const policy = params.get("Policy") ?? params.get("Hls-Policy");
    // CloudFront uses its own substitutions for base64 in custom HLS policies.
    const seconds = policy
      ? JSON.parse(atob(policy.replace(/-/g, "+").replace(/_/g, "=").replace(/~/g, "/")))
          .Statement[0].Condition.DateLessThan["AWS:EpochTime"]
      : Number(params.get("Expires") ?? NaN);
    return Number.isFinite(seconds) ? seconds * 1000 : Infinity;
  } catch {
    return Infinity;
  }
}

const renewalLeadMs = 60_000;

export function refreshDelay(data: MediaData, now = Date.now()) {
  if (!data) return false;
  const media = Array.isArray(data)
    ? data.map((post) => post.thumbnail)
    : data.media;
  let expiry = Infinity;
  for (const item of media) {
    expiry = Math.min(expiry, expiresAt(item?.url), expiresAt(item?.sources?.hls?.url));
  }
  return expiry === Infinity ? false : expiry - now - renewalLeadMs;
}

// A stale response can arrive after its links have expired. Retry once before
// publishing broken URLs to the grid or attaching them to the video player.
export async function fetchFreshMedia<T extends MediaData>(load: () => Promise<T>) {
  const data = await load();
  const delay = refreshDelay(data);
  return delay !== false && delay <= -renewalLeadMs ? load() : data;
}

type MediaQuery = { state: { data: MediaData } };

function refreshIfDue({ state }: MediaQuery, otherwise = false) {
  const delay = refreshDelay(state.data);
  return delay !== false && delay <= 0 ? "always" as const : otherwise;
}

export const mediaRefreshOptions = {
  refetchOnWindowFocus: (query: MediaQuery) => refreshIfDue(query),
  refetchOnReconnect: (query: MediaQuery) => refreshIfDue(query, true),
  refetchOnMount: (query: MediaQuery) => refreshIfDue(query, true),
  refetchInterval({ state }: MediaQuery) {
    const delay = refreshDelay(state.data);
    // Bound retries if the server keeps returning stale links or the clock is ahead.
    return delay === false ? false : Math.max(30_000, delay);
  },
};
