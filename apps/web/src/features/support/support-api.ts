import type { User } from "firebase/auth";
import { publicConfig } from "@/lib/config";
import { firebaseAuth } from "@/lib/firebase";

export const topics = {
  ACCOUNT: "Account access",
  BILLING: "Billing and memberships",
  SAFETY: "Safety and privacy",
  APPEAL: "Moderation appeal",
  CLOSURE: "Account closure",
} as const;

export type Category = keyof typeof topics;
export type SupportCase = {
  id: string;
  category: Category;
  status: "OPEN" | "REPLIED" | "CLOSED" | "WITHDRAWN";
  canAddDetails?: boolean;
  revision: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: number;
  messages: { author: "YOU" | "SUPPORT"; body: string; createdAt: string }[];
};
export type Submission = {
  category: Category;
  requestId: string;
  message: string;
  revision?: string;
};

export const supportKey = (userId: string) => ["support", userId] as const;

export function isCategory(value: unknown): value is Category {
  return typeof value === "string" && Object.hasOwn(topics, value);
}

const endpoint = publicConfig.apiBaseUrl + "/me/support";

export class SupportAccessError extends Error {}

// An account can change while Firebase refreshes a token or while a request
// is in flight. Re-signing into the same UID also starts a new session.
export function ownsSupportSession(user: User) {
  return firebaseAuth.currentUser === user;
}

function checkSession(user: User) {
  if (!ownsSupportSession(user)) throw new SupportAccessError();
}

async function request(user: User, path: string, options: RequestInit) {
  checkSession(user);
  const token = await user.getIdToken();
  checkSession(user);
  const response = await fetch(endpoint + path, {
    ...options,
    signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(options.signal ? [options.signal] : [])]),
    cache: "no-store",
    headers: {
      authorization: "Bearer " + token,
      ...(options.body ? { "content-type": "application/json" } : {}),
    },
  });
  checkSession(user);
  if (response.status === 401 || response.status === 403) throw new SupportAccessError();
  if (response.status === 409) throw new Error("This request has changed. Refresh to see the latest conversation.");
  if (response.status === 429) throw new Error("Wait a minute before sending another message on this topic.");
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    checkSession(user);
    throw new Error(data?.message || "Couldn’t complete this request. Refresh and try again.");
  }
  const data = await response.json();
  checkSession(user);
  return data;
}

export async function getCases(user: User, signal: AbortSignal): Promise<SupportCase[]> {
  const data = await request(user, "", { signal });
  if (!Array.isArray(data.cases)) throw new Error("Couldn’t read your requests.");
  return data.cases;
}

export async function updateCase(
  user: User,
  action: Submission | { category: Category; revision: string },
): Promise<SupportCase> {
  const data = "message" in action
    ? await request(user, "", { method: "POST", body: JSON.stringify(action) })
    : await request(user, "/" + action.category + "?" + new URLSearchParams({ revision: action.revision }),
      { method: "DELETE" });
  if (data.case?.category !== action.category || !data.case.revision || !Array.isArray(data.case.messages)) {
    throw new Error("Couldn’t confirm the change. Refresh your requests before trying again.");
  }
  return data.case;
}
