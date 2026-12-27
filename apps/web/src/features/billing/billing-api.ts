import { getCurrentIdToken } from "@/lib/auth-client";
import { publicConfig } from "@/lib/config";
import {
  stripeDestination,
  type BillingAction,
  type MembershipsResponse,
  type Offer,
} from "./billing";

async function request<T>(path: string, body?: Record<string, string>): Promise<T> {
  const token = await getCurrentIdToken();
  const response = await fetch(publicConfig.apiBaseUrl + path, {
    cache: "no-store",
    method: body ? "POST" : "GET",
    headers: {
      authorization: `Bearer ${token}`,
      ...(body && { "content-type": "application/json" }),
    },
    body: body && JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) {
    throw new Error(result.message ?? "Could not reach billing. Try again later.");
  }
  return result;
}

export function fetchMemberships(cursor?: string, include?: string) {
  const query = new URLSearchParams();
  if (cursor) query.set("cursor", cursor);
  if (include) query.set("include", include);
  return request<MembershipsResponse>(
    "/me/memberships" + (query.size ? "?" + query.toString() : ""),
  );
}

export const fetchOffer = (profileId: string) =>
  request<Offer>("/billing/creators/" + encodeURIComponent(profileId));

export async function openStripe(action: BillingAction, profileId?: string) {
  const { url } = await request<{ url: string }>(
    "/billing/" + action,
    profileId ? { profileId } : {},
  );
  window.location.assign(stripeDestination(action, url));
}
