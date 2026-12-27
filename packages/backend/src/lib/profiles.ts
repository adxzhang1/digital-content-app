import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { batchRead } from "./batch-read.js";
import { documentClient } from "./dynamodb.js";
import { getSignedProcessedMediaUrl } from "./posts.js";
import type { MediaSigningConfig } from "./media-signer.js";
import { isActiveProfile, type ProfileRecord } from "./profile-state.js";

export type { ProfileRecord };

// Page hydrators already need the current profile. Filter that same strong
// read before serializing names, signing avatars or releasing post media.
export async function activeProfiles(table: string, ids: string[], fields?: string[]) {
  const requested = new Set(ids);
  const keys = Array.from(requested, id => ({ PK: "PROFILE#" + id, SK: "METADATA" }));
  const records = await batchRead(table, keys,
    fields && ["profileId", "status", "deletedAt", ...fields]);
  return records.filter((row): row is ProfileRecord =>
    isActiveProfile(row, row.profileId) && requested.has(row.profileId) &&
    row.SK === "METADATA" && row.PK === "PROFILE#" + row.profileId);
}

export async function getProfileById(
  profilesTableName: string,
  profileId: string
): Promise<ProfileRecord | undefined> {
  const result = await documentClient.send(
    new GetCommand({
      TableName: profilesTableName,
      ConsistentRead: true,
      Key: {
        PK: `PROFILE#${profileId}`,
        SK: "METADATA"
      }
    })
  );

  return isActiveProfile(result.Item, profileId) ? result.Item : undefined;
}

export async function hasActiveOwner(table: string, owner: { userId: string; profileId: string }) {
  const profile = await getProfileById(table, owner.profileId);
  return profile?.userId === owner.userId;
}

export async function getProfileByUsername(
  profilesTableName: string,
  username: string
): Promise<ProfileRecord | undefined> {
  const usernameResult = await documentClient.send(
    new GetCommand({
      TableName: profilesTableName,
      ConsistentRead: true,
      Key: {
        PK: `USERNAME#${username}`,
        SK: "METADATA"
      }
    })
  );

  const profileId = usernameResult.Item?.profileId;

  if (!isActiveProfile(usernameResult.Item, profileId)) {
    return undefined;
  }

  const profile = await getProfileById(profilesTableName, profileId);
  return profile?.username === username ? profile : undefined;
}

type AvatarSize = "profile" | "small";

const toProfilePictureResponse = async (
  profilePicture: unknown,
  signingConfig: MediaSigningConfig,
  size: AvatarSize
) => {
  if (!profilePicture || typeof profilePicture !== "object") {
    return undefined;
  }

  const picture = profilePicture as Record<string, unknown> & {
    thumbnail?: { key: string; width: number; height: number };
  };
  const thumbnail = size === "small" ? picture.thumbnail : undefined;

  return {
    imageId: String(picture.imageId ?? ""),
    url: await getSignedProcessedMediaUrl(signingConfig, thumbnail?.key ?? picture.processedKey),
    width: Number(thumbnail?.width ?? picture.width ?? 0),
    height: Number(thumbnail?.height ?? picture.height ?? 0)
  };
};

export const toProfileResponse = async (
  profile: Record<string, unknown>,
  signingConfig: MediaSigningConfig,
  size: AvatarSize = "profile"
) => ({
  profileId: String(profile.profileId),
  username: String(profile.username),
  displayName: String(profile.displayName),
  bio: String(profile.bio),
  counts: profile.counts as Record<string, unknown>,
  image: await toProfilePictureResponse(profile.image, signingConfig, size)
});
