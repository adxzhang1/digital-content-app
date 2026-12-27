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
import { activeProfileCondition } from "../lib/profile-state.js";
import { getProfileById } from "../lib/profiles.js";
import { s3Client } from "../lib/s3.js";

const mediaBucketName = requireEnv("MEDIA_BUCKET_NAME");
const profilesTableName = requireEnv("PROFILES_TABLE_NAME");

type ProfilePicture = {
  imageId: string;
  profileId: string;
  status: "PROCESSING" | "READY" | "FAILED";
  originalKey: string;
  contentType: string;
  processedKey?: string;
  thumbnail?: { key: string; width: number; height: number };
};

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

async function deletePreviousProfilePicture(previousImageId: unknown) {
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
    const keys = getProfilePictureKeys(result.Item);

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
        }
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
    image.profileId !== profileId ||
    image.status !== "PROCESSING"
  ) {
    return;
  }

  const batch = imageBatch(`profiles/processed/${profileId}/${imageId}`);
  const profile = await getProfileById(profilesTableName, profileId);
  try {
    if (!profile) throw new Error("Creator unavailable.");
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
    const updatedAt = new Date().toISOString();
    const profilePicture = {
      imageId,
      processedKey: main.key,
      width: main.width,
      height: main.height,
      thumbnail
    };

    const owner = activeProfileCondition(profileId);
    const previousImageId = profile.imageId;
    await batch.save(mediaBucketName);

    await documentClient.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: profilesTableName,
              Key: {
                PK: `PROFILE_IMAGE#${imageId}`,
                SK: "METADATA"
              },
              ConditionExpression: "#status = :processing AND profileId = :ownerProfile",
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
                ":processing": "PROCESSING",
                ":ownerProfile": profileId,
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
              ConditionExpression: owner.ConditionExpression,
              UpdateExpression:
                "SET imageId = :imageId, #image = :image, updatedAt = :updatedAt",
              ExpressionAttributeNames: {
                ...owner.ExpressionAttributeNames,
                "#image": "image"
              },
              ExpressionAttributeValues: {
                ...owner.ExpressionAttributeValues,
                ":imageId": imageId,
                ":image": profilePicture,
                ":updatedAt": updatedAt
              }
            }
          }
        ]
      })
    );

    if (typeof previousImageId === "string" && previousImageId !== imageId) {
      await deletePreviousProfilePicture(previousImageId);
    }
  } catch (error) {
    if (
      error instanceof Error &&
      error.name === "ConditionalCheckFailedException"
    ) {
      return;
    }

    const canceled = error instanceof TransactionCanceledException ? error.CancellationReasons : undefined;
    const replaced = canceled?.[0]?.Code === "ConditionalCheckFailed";
    const unavailable = !profile || canceled?.[1]?.Code === "ConditionalCheckFailed";
    if (replaced || unavailable) await batch.discardUnpublished(mediaBucketName);
    if (replaced) return;
    if (!unavailable && shouldRetry(error, attempt)) throw error;
    const updatedAt = new Date().toISOString();

    try {
      await documentClient.send(
        new UpdateCommand({
          TableName: profilesTableName,
          Key: {
            PK: `PROFILE_IMAGE#${imageId}`,
            SK: "METADATA"
          },
          ConditionExpression: "#status = :processing AND profileId = :ownerProfile",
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
            ":processing": "PROCESSING",
            ":ownerProfile": profileId,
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

    if (!unavailable) throw error;
  }
}

export async function handler(event: SQSEvent) {
  return processMediaBatch(event, async (body, attempt) => {
    const { profileId, imageId } = JSON.parse(body) as { profileId: string; imageId: string };
    await processProfilePicture(profileId, imageId, attempt);
  });
}
