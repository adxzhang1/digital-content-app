import { getCurrentIdToken } from "@/lib/auth-client";
import { publicConfig } from "@/lib/config";

export type ActivityEvent = {
  id: string;
  kind: "LIKE" | "FOLLOW" | "COMMENT";
  actor: {
    profileId: string;
    username: string;
    displayName: string;
    image?: { url?: string };
  };
  createdAt: string;
  postId?: string;
  read: boolean;
};

export type ActivityPage = {
  events: ActivityEvent[];
  nextCursor?: string;
};

const endpoint = publicConfig.apiBaseUrl + "/me/activity";

export async function getActivity(cursor: string | undefined, signal: AbortSignal): Promise<ActivityPage> {
  const search = cursor ? "?" + new URLSearchParams({ cursor }) : "";
  const response = await fetch(endpoint + search, {
    signal,
    cache: "no-store",
    headers: { authorization: "Bearer " + await getCurrentIdToken() },
  });
  if (!response.ok) throw new Error("Couldn’t load activity.");
  const data: ActivityPage = await response.json();
  if (!Array.isArray(data.events)) throw new Error("Couldn’t read activity.");
  return data;
}

export async function markRead(throughId: string) {
  const response = await fetch(endpoint + "/read", {
    method: "PUT",
    cache: "no-store",
    headers: {
      authorization: "Bearer " + await getCurrentIdToken(),
      "content-type": "application/json",
    },
    body: JSON.stringify({ throughId }),
  });
  if (response.status === 404) throw new Error("This activity has changed. Refresh to see the latest updates.");
  if (!response.ok) throw new Error("Couldn’t mark activity as read. Please try again.");
  const data: { throughId: string } = await response.json();
  if (!data.throughId) throw new Error("Couldn’t confirm the update. Refresh to try again.");
  return data.throughId;
}
