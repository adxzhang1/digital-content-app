export const usernamePattern = /^[a-z0-9][a-z0-9-]{2,30}[a-z0-9]$/;

export const usernameKey = (username: string) => ({
  PK: `USERNAME#${username}`, SK: "METADATA"
});

export const creatorKey = (profileId: string) => ({
  PK: `PROFILE#${profileId}`, SK: "METADATA"
});

// Store a pointer only. Profile edits need no extra write and search always
// hydrates the current public profile after checking the canonical alias.
export const creatorSearchKey = (username: string) => ({
  PK: `SEARCH#${username.slice(0, 2)}`, SK: `USERNAME#${username}`
});

export function matchesCreator(
  profile: Record<string, unknown> | undefined,
  username: string,
  profileId: string
) {
  return profile?.username === username && profile.profileId === profileId &&
    profile.deletedAt === undefined && (profile.status === undefined || profile.status === "ACTIVE");
}
