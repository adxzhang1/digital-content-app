import type { User } from "firebase/auth";
import { getCurrentIdToken } from "@/lib/auth-client";
import { publicConfig } from "@/lib/config";
import { firebaseAuth } from "@/lib/firebase";
import type { Profile } from "@/features/profile/profile-data";

const apiBaseUrl = publicConfig.apiBaseUrl;

type SubscriptionStatusResponse = {
  subscribed?: boolean;
  message?: string;
};

type SubscriptionsResponse = {
  profiles?: Profile[];
  nextCursor?: string;
  message?: string;
};

export const subscriptionsQueryKey = ["subscriptions"];
export const profileSubscriptionQueryRoot = ["profile-subscription"];

export const profileSubscriptionQueryKey = (profileId: string) => [
  ...profileSubscriptionQueryRoot,
  profileId,
];

async function authorizedRequest<T extends { message?: string }>(
  user: User | null, path: string, init: RequestInit = {},
) {
  if (!user || firebaseAuth.currentUser !== user) throw new Error("Sign in again.");
  const idToken = await getCurrentIdToken(false, user.uid);
  const deadline = AbortSignal.timeout(15000);
  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...init,
    cache: "no-store",
    signal: init.signal ? AbortSignal.any([init.signal, deadline]) : deadline,
    headers: {
      ...init.headers,
      authorization: `Bearer ${idToken}`,
    },
  });
  const data = await response.json() as T;
  // A Firebase session can change in another tab while this request runs.
  if (firebaseAuth.currentUser !== user) throw new Error("Your account changed.");
  if (!response.ok) throw new Error(data.message ?? "Could not update following.");
  return data;
}

export async function getProfileSubscription(user: User | null, profileId: string, signal: AbortSignal) {
  const data = await authorizedRequest<SubscriptionStatusResponse>(
    user, `/subscriptions/profile/${encodeURIComponent(profileId)}`, { signal }
  );
  if (typeof data.subscribed !== "boolean") {
    throw new Error(data.message ?? "Could not load subscription.");
  }

  return data.subscribed;
}

export async function updateProfileSubscription(user: User | null, profileId: string, subscribe: boolean) {
  const data = await authorizedRequest<SubscriptionStatusResponse>(
    user, `/subscriptions/profile/${encodeURIComponent(profileId)}`, { method: subscribe ? "PUT" : "DELETE" }
  );
  if (typeof data.subscribed !== "boolean") {
    throw new Error(data.message ?? "Could not update subscription.");
  }

  return data.subscribed;
}

export async function getSubscriptionsPage(user: User | null, cursor: string | undefined, signal: AbortSignal): Promise<{
  profiles: Profile[];
  nextCursor?: string;
}> {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  const data = await authorizedRequest<SubscriptionsResponse>(user, `/me/subscriptions${query}`, { signal });
  if (!Array.isArray(data.profiles)) {
    throw new Error(data.message ?? "Could not load subscriptions.");
  }

  return { profiles: data.profiles, nextCursor: data.nextCursor };
}
