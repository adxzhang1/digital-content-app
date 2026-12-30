import type { ProfilePostDetail, ProfilePostSummary } from "./profile-data";

type MediaData = ProfilePostDetail | undefined;

export function expiresAt(url?: string) {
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

export function isMediaExpired(url?: string, now = Date.now()) {
  return expiresAt(url) <= now;
}

const renewalLeadMs = 60_000;

export function mediaExpiresAt(data: MediaData | ProfilePostSummary) {
  if (!data) return Infinity;
  if (!("media" in data)) return expiresAt(data.thumbnail?.url);
  let expiry = Infinity;
  for (const item of data.media) {
    expiry = Math.min(expiry, expiresAt(item?.url), expiresAt(item?.sources?.hls?.url));
  }
  return expiry;
}

export function refreshDelay(data: MediaData, now = Date.now()) {
  const expiry = mediaExpiresAt(data);
  return expiry === Infinity ? false : expiry - now - renewalLeadMs;
}

export function hasExpiredMedia(data: MediaData) {
  const delay = refreshDelay(data);
  return delay !== false && delay <= -renewalLeadMs;
}

// A stale response can arrive after its links have expired. Retry once before
// publishing broken URLs to the preview or video player.
export async function fetchFreshMedia<T extends MediaData>(load: () => Promise<T>) {
  const data = await load();
  if (!hasExpiredMedia(data)) return data;
  const renewed = await load();
  if (hasExpiredMedia(renewed)) throw new Error("Media links have expired.");
  return renewed;
}

type MediaQuery = { state: { data: MediaData; status?: string } };

function refreshIfDue({ state }: MediaQuery, otherwise = false) {
  if (state.status === "error") return "always";
  const delay = refreshDelay(state.data);
  return delay !== false && delay <= 0 ? "always" as const : otherwise;
}

export const activePostRefreshOptions = {
  refetchOnWindowFocus: (query: MediaQuery) => refreshIfDue(query),
  refetchOnReconnect: (query: MediaQuery) => refreshIfDue(query, true),
  refetchOnMount: (query: MediaQuery) => refreshIfDue(query, true),
  refetchInterval({ state }: MediaQuery) {
    // React Query retains the last successful response on a renewal failure.
    // Leave recovery to an explicit retry, focus, reconnect or remount.
    if (state.status === "error") return false;
    const delay = refreshDelay(state.data);
    if (delay === false || delay <= -renewalLeadMs) return false;
    // For a short-lived replacement, wait until expiry before checking again.
    const next = delay > 0 ? delay : delay + renewalLeadMs;
    // Browser timers overflow at 2^31 ms. A device clock far behind the
    // server must not turn an unusually distant expiry into a tight loop.
    return Math.min(2_147_483_647, Math.max(30_000, next));
  },
};
