import { getCurrentIdToken } from "@/lib/auth-client";
import { apiFetch } from "@/lib/api";
import type { Profile } from "./profile-data";

export const profileQueryKey = (username: string) => ["profile", username];

export async function getProfile(
  username: string,
  init?: Pick<RequestInit, "cache" | "signal">
): Promise<Profile | null> {
  const response = await apiFetch(`/profiles/${encodeURIComponent(username)}`, init);

  if (response.status === 404) {
    return null;
  }

  if (!response.ok) {
    throw new Error("Could not load profile.");
  }

  const data = (await response.json()) as {
    profile?: Profile;
    message?: string;
  };

  if (!data.profile) {
    throw new Error(data.message ?? "Could not load profile.");
  }

  return data.profile;
}

export async function updateCurrentProfile({
  bio,
  displayName,
}: {
  bio: string;
  displayName: string;
}) {
  const token = await getCurrentIdToken();
  const response = await apiFetch("/me/profile", {
    method: "PATCH",
    token,
    body: { bio, displayName },
  });
  const data = (await response.json()) as {
    profile?: Profile;
    message?: string;
  };

  if (!response.ok || !data.profile) {
    throw new Error(data.message ?? "Could not update profile.");
  }

  return data.profile;
}
