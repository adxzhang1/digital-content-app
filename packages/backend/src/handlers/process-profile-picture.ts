import type { SQSEvent } from "aws-lambda";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import {
  DeleteObjectsCommand,
  GetObjectCommand
} from "@aws-sdk/client-s3";
import {
  DeleteCommand,
  GetCommand,
  TransactWriteCommand,
  UpdateCommand
} from "@aws-sdk/lib-dynamodb";
import { imageBatch } from "../lib/image-batch.js";
import { imageInput } from "../lib/image-input.js";
import { processMediaBatch, shouldRetry } from "../lib/media-batch.js";
import { maxImageBytes } from "../lib/upload-quota.js";
import { documentClient } from "../lib/dynamodb.js";
import { requireEnv } from "../lib/env.js";
import { activeOwnerCondition, activeProfileCondition } from "../lib/profile-state.js";
import { getProfileById, type ProfileRecord } from "../lib/profiles.js";
import { s3Client } from "../lib/s3.js";

const mediaBucketName = requireEnv("MEDIA_BUCKET_NAME");
const profilesTableName = requireEnv("PROFILES_TABLE_NAME");

type ProfilePicture = {
  imageId: string;
  profileId: string;
  userId?: string;
  status: "PROCESSING" | "READY" | "FAILED";
  originalKey: string;
  contentType: string;
  processedKey?: string;
  thumbnail?: { key: string; width: number; height: number };
};

class SupersededPicture extends Error {}

function currentId(profile: ProfileRecord) {
  const id = profile.imageId ?? (profile.image as { imageId?: unknown } | undefined)?.imageId;
  return typeof id === "string" ? id : undefined;
}

// Reservations use server-generated UUIDv7 IDs. Their lexical order reflects
// creation time, with a stable tie-breaker for uploads in the same millisecond.
// An opaque legacy ID is replaceable only against the original snapshot.
const orderedId = /^img_[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
function newerThan(imageId: string, previous?: string) {
  if (previous === imageId) return false;
  if (!previous || !orderedId.test(previous)) return undefined;
  return orderedId.test(imageId) && imageId > previous;
}

function avatarGuard(profile: ProfileRecord) {
  const { profileId, userId } = profile;
  const owner = typeof userId === "string" && userId
    ? activeOwnerCondition({ profileId, userId })
    : activeProfileCondition(profileId);
  const conditions = [owner.ConditionExpression];
  if (userId === undefined) conditions.push("attribute_not_exists(userId)");
  const values: Record<string, unknown> = { ...owner.ExpressionAttributeValues };
  // Compare only avatar fields so editing the bio cannot invalidate a job.
  // Missing attributes are part of the expected state for first uploads.
  for (const [field, name] of [["imageId", "imageId"], ["image", "#image"]] as const) {
    if (profile[field] === undefined) {
      conditions.push(`attribute_not_exists(${name})`);
    } else {
      conditions.push(`${name} = :old_${field}`);
      values[":old_" + field] = profile[field];
    }
  }
  return {
    ConditionExpression: conditions.join(" AND "),
    ExpressionAttributeNames: { ...owner.ExpressionAttributeNames, "#image": "image" },
    ExpressionAttributeValues: values
  };
}

const getProfilePictureKeys = (image: unknown) => {
  if (!image || typeof image !== "object") {
    return [];
  }

  const profilePicture = image as Partial<ProfilePicture>;

  return [
    ...new Set([
      profilePicture.originalKey,
      profilePicture.processedKey,
      profilePicture.thumbnail?.key
    ].filter(
      (key): key is string => typeof key === "string" && key.length > 0
    ))
  ];
};

async function deletePreviousProfilePicture(profileId: string, previousImageId: string | undefined) {
  if (typeof previousImageId !== "string" || previousImageId.length === 0) {
    return;
  }

  try {
    const result = await documentClient.send(
      new GetCommand({
        ConsistentRead: true,
        TableName: profilesTableName,
        Key: {
          PK: `PROFILE_IMAGE#${previousImageId}`,
          SK: "METADATA"
        }
      })
    );
    if (result.Item?.profileId !== profileId || result.Item.status !== "READY" ||
        result.Item.imageId !== previousImageId) return;
    const keys = getProfilePictureKeys(result.Item).filter(key =>
      ["original", "original-v2", "processed"].some(folder => {
        const prefix = `profiles/${folder}/${profileId}/${previousImageId}`;
        return key.startsWith(prefix + "/") || key.startsWith(prefix + ".");
      }));

    if (keys.length === 0) {
      return;
    }

    const removed = await s3Client.send(
      new DeleteObjectsCommand({
        Bucket: mediaBucketName,
        Delete: {
          Objects: keys.map((key) => ({ Key: key })),
          Quiet: true
        }
      })
    );

    if (removed.Errors?.length) throw new Error("Incomplete avatar cleanup.");

    await documentClient.send(
      new DeleteCommand({
        TableName: profilesTableName,
        Key: {
          PK: `PROFILE_IMAGE#${previousImageId}`,
          SK: "METADATA"
        },
        ConditionExpression: "profileId = :profile AND imageId = :image AND #status = :ready",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: { ":profile": profileId, ":image": previousImageId, ":ready": "READY" }
      })
    );
  } catch (error) {
    console.warn("Failed to delete previous profile picture.", {
      error,
      previousImageId
    });
  }
}

async function processProfilePicture(profileId: string, imageId: string, attempt: number) {
  const result = await documentClient.send(
    new GetCommand({
      ConsistentRead: true,
      TableName: profilesTableName,
      Key: {
        PK: `PROFILE_IMAGE#${imageId}`,
        SK: "METADATA"
      }
    })
  );
  const image = result.Item as ProfilePicture | undefined;

  if (
    !image ||
    (image.imageId !== undefined && image.imageId !== imageId) ||
    image.profileId !== profileId ||
    image.status !== "PROCESSING"
  ) {
    return;
  }

  const batch = imageBatch(`profiles/processed/${profileId}/${imageId}`);
  const profile = await getProfileById(profilesTableName, profileId);
  const processing = "#status = :processing AND profileId = :ownerProfile AND " +
    (image.userId === undefined ? "attribute_not_exists(userId)" : "userId = :uploadOwner");
  const expected = {
    ":processing": "PROCESSING",
    ":ownerProfile": profileId,
    ...(image.userId !== undefined && { ":uploadOwner": image.userId })
  };
  try {
    if (!profile || (profile.userId !== undefined && (typeof profile.userId !== "string" || !profile.userId)) ||
        (image.userId !== undefined && image.userId !== profile.userId)) {
      throw new SupersededPicture("Creator unavailable.");
    }
    if (newerThan(imageId, currentId(profile)) === false) {
      throw new SupersededPicture("A newer profile picture is active.");
    }
    const original = await s3Client.send(
      new GetObjectCommand({
        Bucket: mediaBucketName,
        Key: image.originalKey
      })
    );

    if (!original.Body || (original.ContentLength ?? 0) > maxImageBytes) {
      throw new Error("Invalid profile picture size.");
    }

    const { source, info } = await imageInput(await original.Body.transformToByteArray());
    const { width, height } = info;
    const size = Math.min(width, height, 320);
    const prepareSquare = async (edge: number, quality: number) => {
      const data = await source.clone()
        .rotate()
        .resize(edge, edge, { fit: "cover" })
        .webp({ quality })
        .toBuffer();
      const key = batch.add(`${edge}.webp`, data, "image/webp");
      return { key, width: edge, height: edge };
    };

    const main = await prepareSquare(size, 82);
    const thumbnail = size > 160 ? await prepareSquare(160, 76) : main;
    const profilePicture = {
      imageId,
      processedKey: main.key,
      width: main.width,
      height: main.height,
      thumbnail
    };

    await batch.save(mediaBucketName);

    async function publish(previous: ProfileRecord) {
      const guard = avatarGuard(previous);
      const updatedAt = new Date().toISOString();
      await documentClient.send(new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: profilesTableName,
              Key: {
                PK: `PROFILE_IMAGE#${imageId}`,
                SK: "METADATA"
              },
              ConditionExpression: processing,
              UpdateExpression:
                [
                  "SET #status = :ready,",
                  "processedKey = :processedKey,",
                  "#thumbnail = :thumbnail,",
                  "width = :width,",
                  "height = :height,",
                  "updatedAt = :updatedAt"
                ].join(" "),
              ExpressionAttributeNames: {
                "#thumbnail": "thumbnail",
                "#status": "status"
              },
              ExpressionAttributeValues: {
                ...expected,
                ":ready": "READY",
                ":processedKey": main.key,
                ":thumbnail": thumbnail,
                ":width": main.width,
                ":height": main.height,
                ":updatedAt": updatedAt
              }
            }
          },
          {
            Update: {
              TableName: profilesTableName,
              Key: {
                PK: `PROFILE#${profileId}`,
                SK: "METADATA"
              },
              ...guard,
              UpdateExpression:
                "SET imageId = :imageId, #image = :image, updatedAt = :updatedAt",
              ExpressionAttributeValues: {
                ...guard.ExpressionAttributeValues,
                ":imageId": imageId,
                ":image": profilePicture,
                ":updatedAt": updatedAt
              }
            }
          }
        ]
      }));
    }

    let previous = profile;
    try {
      await publish(previous);
    } catch (error) {
      const canceled = error instanceof TransactionCanceledException ? error.CancellationReasons : undefined;
      if (canceled?.[0]?.Code === "ConditionalCheckFailed" ||
          canceled?.[1]?.Code !== "ConditionalCheckFailed") throw error;
      // Another upload may have finished first. Rebase once, only if this
      // reservation is strictly newer and the same owner is still active.
      const latest = await getProfileById(profilesTableName, profileId).catch(async readError => {
        // The first transaction was definitively rejected.
        await batch.discardUnpublished(mediaBucketName);
        throw readError;
      });
      if (!latest || latest.userId !== profile.userId || !newerThan(imageId, currentId(latest))) {
        throw new SupersededPicture("Profile picture changed during processing.");
      }
      previous = latest;
      await publish(previous);
    }

    await deletePreviousProfilePicture(profileId, currentId(previous));
  } catch (error) {
    const superseded = error instanceof SupersededPicture;
    // A timeout could represent a successful write. Only a definitive
    // rejection permits removing this attempt's uniquely named variants.
    if (superseded || error instanceof TransactionCanceledException) {
      await batch.discardUnpublished(mediaBucketName);
    }
    if (error instanceof TransactionCanceledException &&
        error.CancellationReasons?.[0]?.Code === "ConditionalCheckFailed") return;
    if (!superseded && shouldRetry(error, attempt)) throw error;
    const updatedAt = new Date().toISOString();

    try {
      await documentClient.send(
        new UpdateCommand({
          TableName: profilesTableName,
          Key: {
            PK: `PROFILE_IMAGE#${imageId}`,
            SK: "METADATA"
          },
          ConditionExpression: processing,
          UpdateExpression:
            [
              "SET #status = :failed,",
              "failedAt = :updatedAt,",
              "failureReason = :failureReason,",
              "updatedAt = :updatedAt"
            ].join(" "),
          ExpressionAttributeNames: {
            "#status": "status"
          },
          ExpressionAttributeValues: {
            ...expected,
            ":failed": "FAILED",
            ":failureReason":
              error instanceof Error ? error.message : "Image processing failed.",
            ":updatedAt": updatedAt
          }
        })
      );
    } catch (updateError) {
      if (
        updateError instanceof Error &&
        updateError.name === "ConditionalCheckFailedException"
      ) {
        return;
      }

      throw updateError;
    }

    if (!superseded) throw error;
  }
}

export async function handler(event: SQSEvent) {
  return processMediaBatch(event, async (body, attempt) => {
    const { profileId, imageId } = JSON.parse(body) as { profileId: string; imageId: string };
    await processProfilePicture(profileId, imageId, attempt);
  });
}
