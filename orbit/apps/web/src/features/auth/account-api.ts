import type { User } from "firebase/auth";
import { getCurrentIdToken } from "@/lib/auth-client";
import { apiFetch } from "@/lib/api";

export type AppAccount = {
  canModerate?: boolean;
  userId: string;
  profileId: string;
  username: string;
  displayName: string;
  email: string;
};

type MeResponse = {
  status?: "ready" | "needs_onboarding";
  user?: AppAccount;
  message?: string;
};

export type AccountResponse =
  | { status: "needs_onboarding" }
  | { status: "ready"; user: AppAccount };

export const accountQueryKey = (firebaseUid: string) => [
  "account",
  firebaseUid,
];

export async function fetchAccount(
  firebaseUser: User,
  options?: {
    forceTokenRefresh?: boolean;
  }
): Promise<AccountResponse> {
  const token = await firebaseUser.getIdToken(options?.forceTokenRefresh);
  const response = await apiFetch("/me", { token });
  const data = (await response.json()) as MeResponse;

  if (!response.ok) {
    throw new Error(data.message ?? "Could not load account.");
  }

  if (data.status === "needs_onboarding") {
    return {
      status: "needs_onboarding",
    };
  }

  if (data.status !== "ready" || !data.user) {
    throw new Error("Could not load account.");
  }

  return {
    status: "ready",
    user: data.user,
  };
}

export class UsernameTakenError extends Error {
  constructor() {
    super("That username is taken. Try another one.");
  }
}

export async function completeOnboarding({
  displayName,
  username,
}: {
  displayName: string;
  username: string;
}) {
  const token = await getCurrentIdToken();
  const response = await apiFetch("/me/onboarding", {
    method: "POST",
    token,
    body: { username, displayName },
  });
  const data = (await response.json()) as {
    code?: string;
    message?: string;
  };

  if (!response.ok) {
    if (data.code === "ACCOUNT_ALREADY_ONBOARDED") return;
    if (data.code === "ONBOARDING_CONFLICT") throw new UsernameTakenError();
    throw new Error(data.message ?? "Could not create account profile.");
  }
}
