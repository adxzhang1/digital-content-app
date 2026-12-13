import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "./dynamodb.js";
import { getSignedProcessedMediaUrl } from "./posts.js";
import type { MediaSigningConfig } from "./media-signer.js";

export type ProfileRecord = Record<string, unknown> & {
  profileId: string;
};

export async function getProfileById(
  profilesTableName: string,
  profileId: string
): Promise<ProfileRecord | undefined> {
  const result = await documentClient.send(
    new GetCommand({
      TableName: profilesTableName,
      Key: {
        PK: `PROFILE#${profileId}`,
        SK: "METADATA"
      }
    })
  );

  return result.Item as ProfileRecord | undefined;
}

export async function getProfileByUsername(
  profilesTableName: string,
  username: string
): Promise<ProfileRecord | undefined> {
  const usernameResult = await documentClient.send(
    new GetCommand({
      TableName: profilesTableName,
      Key: {
        PK: `USERNAME#${username}`,
        SK: "METADATA"
      }
    })
  );

  const profileId = usernameResult.Item?.profileId;

  if (!profileId) {
    return undefined;
  }

  return getProfileById(profilesTableName, String(profileId));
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
  userId: String(profile.userId),
  username: String(profile.username),
  displayName: String(profile.displayName),
  bio: String(profile.bio),
  counts: profile.counts as Record<string, unknown>,
  image: await toProfilePictureResponse(profile.image, signingConfig, size)
});
