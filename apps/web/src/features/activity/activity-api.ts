import type { User } from "firebase/auth";
import type { Action, Rationale } from "@digital-content/core/moderation";
import { getCurrentIdToken } from "@/lib/auth-client";
import { publicConfig } from "@/lib/config";
import { firebaseAuth } from "@/lib/firebase";

type ActivityEntry = {
  id: string;
  createdAt: string;
  read: boolean;
};

export type SocialEvent = ActivityEntry & {
  kind: "LIKE" | "FOLLOW" | "COMMENT";
  actor: {
    profileId: string;
    username: string;
    displayName: string;
    image?: { url?: string };
  };
  postId?: string;
};

export type ModerationEvent = ActivityEntry & {
  kind: "MODERATION";
  caseId: string;
  action: Exclude<Action, "resolve">;
  rationale: Rationale;
  postId: string;
  commentId?: string;
  sourceCaseId?: string;
};

export type ActivityEvent = SocialEvent | ModerationEvent;

export type ActivityPage = {
  events: ActivityEvent[];
  nextCursor?: string;
};
export type ActivityScope = "all" | "notices";

const endpoint = publicConfig.apiBaseUrl + "/me/activity";

export class ActivityAccessError extends Error {}

function checkSession(user: User) {
  if (firebaseAuth.currentUser !== user) throw new ActivityAccessError();
}

async function request(user: User, suffix: string, options: RequestInit) {
  checkSession(user);
  const token = await getCurrentIdToken(false, user.uid);
  checkSession(user);
  const response = await fetch(endpoint + suffix, {
    ...options,
    cache: "no-store",
    signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(options.signal ? [options.signal] : [])]),
    headers: {
      authorization: "Bearer " + token,
      ...(options.body ? { "content-type": "application/json" } : {}),
    },
  });
  checkSession(user);
  if (response.status === 401 || response.status === 403) throw new ActivityAccessError();
  return response;
}

export async function getActivity(
  user: User, scope: ActivityScope, cursor: string | undefined, signal: AbortSignal,
): Promise<ActivityPage> {
  const search = new URLSearchParams({ notices: scope === "notices" ? "only" : "1" });
  if (cursor) search.set("cursor", cursor);
  const response = await request(user, "?" + search, { signal });
  if (!response.ok) throw new Error("Couldn’t load activity.");
  const data: ActivityPage = await response.json();
  checkSession(user);
  if (!Array.isArray(data.events)) throw new Error("Couldn’t read activity.");
  return data;
}

export async function markRead(user: User, throughId: string) {
  const response = await request(user, "/read", {
    method: "PUT",
    body: JSON.stringify({ throughId }),
  });
  if (response.status === 404) throw new Error("This activity has changed. Refresh to see the latest updates.");
  if (!response.ok) throw new Error("Couldn’t mark activity as read. Please try again.");
  const data: { throughId: string } = await response.json();
  checkSession(user);
  if (!data.throughId) throw new Error("Couldn’t confirm the update. Refresh to try again.");
  return data.throughId;
}
