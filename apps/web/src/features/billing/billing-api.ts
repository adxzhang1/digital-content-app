import { assertCurrentAccount, getCurrentIdToken } from "@/lib/auth-client";
import { publicConfig } from "@/lib/config";
import {
  stripeDestination,
  type BillingAction,
  type MembershipsResponse,
  type Offer,
} from "./billing";

type BillingRequest = { uid: string; signal: AbortSignal };

async function request<T>(
  path: string,
  { uid, signal }: BillingRequest,
  body?: Record<string, string>,
): Promise<T> {
  signal.throwIfAborted();
  const token = await getCurrentIdToken(false, uid);
  signal.throwIfAborted();
  const response = await fetch(publicConfig.apiBaseUrl + path, {
    signal,
    cache: "no-store",
    method: body ? "POST" : "GET",
    headers: {
      authorization: `Bearer ${token}`,
      ...(body && { "content-type": "application/json" }),
    },
    body: body && JSON.stringify(body),
  });
  const result = await response.json();
  signal.throwIfAborted();
  assertCurrentAccount(uid);
  if (!response.ok) {
    throw new Error(result.message ?? "Could not reach billing. Try again later.");
  }
  return result;
}

export function fetchMemberships(actor: BillingRequest, cursor?: string, include?: string) {
  const query = new URLSearchParams();
  if (cursor) query.set("cursor", cursor);
  if (include) query.set("include", include);
  return request<MembershipsResponse>(
    "/me/memberships" + (query.size ? "?" + query.toString() : ""),
    actor,
  );
}

export const fetchOffer = (actor: BillingRequest, profileId: string) =>
  request<Offer>("/billing/creators/" + encodeURIComponent(profileId), actor);

export async function openStripe({
  action, profileId, source, ...actor
}: BillingRequest & { action: BillingAction; profileId?: string; source: string }) {
  if (!navigator.onLine) throw new Error("You’re offline. Reconnect and try again.");
  try {
    const { url } = await request<{ url: string }>(
      "/billing/" + action, actor, profileId ? { profileId } : {},
    );
    // A hosted link belongs to the session and screen that requested it.
    // Never expose the link as a query result or return it to a later page.
    if (actor.signal.aborted || document.hidden || window.location.href !== source) return;
    assertCurrentAccount(actor.uid);
    window.location.assign(stripeDestination(action, url));
  } catch (error) {
    if (!actor.signal.aborted) throw error;
  }
}
