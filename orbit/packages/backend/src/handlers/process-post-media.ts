import { randomUUID } from "node:crypto";
import type { SQSEvent } from "aws-lambda";
import { CopyObjectCommand } from "@aws-sdk/client-s3";
import { CreateJobCommand } from "@aws-sdk/client-mediaconvert";
import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { processingMedia } from "../lib/media-handoff.js";
import { imageBatch } from "../lib/image-batch.js";
import { loadImage } from "../lib/image-input.js";
import { processMediaBatch, shouldRetry } from "../lib/media-batch.js";
import { publishPost, transitionPost } from "../lib/publish-post.js";
import { getProfileById } from "../lib/profiles.js";
import { renderPreviewImage } from "../lib/preview-image.js";
import { documentClient } from "../lib/dynamodb.js";
import { requireEnv } from "../lib/env.js";
import { mediaConvertClient, prepareVideoJob } from "../lib/mediaconvert.js";
import { s3Client } from "../lib/s3.js";

const mediaBucketName = requireEnv("MEDIA_BUCKET_NAME");
const postsTableName = requireEnv("POSTS_TABLE_NAME");
const mediaConvertRoleArn = requireEnv("MEDIACONVERT_ROLE_ARN");

type UploadedMedia = {
  mediaId: string;
  position: number;
  originalKey: string;
};

type ImagePostMedia = UploadedMedia & { type: "IMAGE" };
type VideoPostMedia = UploadedMedia & { type: "VIDEO" };

async function submitVideoJob(
  post: Record<string, unknown>,
  item: VideoPostMedia
) {
  const postId = String(post.postId);
  const profileId = String(post.profileId);
  // S3 POST grants can be reused until expiry. Probe and transcode exactly
  // the same snapshot in a prefix the uploader cannot overwrite.
  const dispatchId = randomUUID();
  const inputKey = `posts/input-v2/${profileId}/${postId}/${dispatchId}.${item.originalKey.split(".").at(-1)}`;
  await s3Client.send(new CopyObjectCommand({
    Bucket: mediaBucketName,
    Key: inputKey,
    CopySource: `${mediaBucketName}/${item.originalKey.split("/").map(encodeURIComponent).join("/")}`
  }));
  const outputPrefix = `posts/processed/${profileId}/${postId}/${item.position}-${item.mediaId}`;
  const { media, settings } = await prepareVideoJob(mediaBucketName, inputKey, outputPrefix);

  // Only the worker that claimed this dispatch may submit a paid job.
  const claimed = await transitionPost(postsTableName, post, {
    UpdateExpression:
      "SET #media = :media, dispatchId = :dispatch, updatedAt = :updatedAt, " +
      "version = if_not_exists(version, :zero) + :one",
    claimVideo: true,
    ExpressionAttributeNames: { "#media": "media" },
    ExpressionAttributeValues: {
      ":media": [{ ...item, ...media }], ":dispatch": dispatchId,
      ":updatedAt": new Date().toISOString(), ":zero": 0, ":one": 1
    }
  });
  if (!claimed) return;

  const job = await mediaConvertClient.send(new CreateJobCommand({
    ClientRequestToken: postId,
    Role: mediaConvertRoleArn,
    UserMetadata: { postId, dispatchId, bucket: mediaBucketName },
    Settings: settings
  }));
  if (!job.Job?.Id) throw new Error("MediaConvert did not return a job ID.");
  // EventBridge can complete the matching dispatch even if the optional job
  // ID write fails. Never submit a second paid job to repair this metadata.
  try {
    await documentClient.send(new UpdateCommand({
      TableName: postsTableName,
      Key: { PK: `POST#${postId}`, SK: "METADATA" },
      UpdateExpression: "SET mediaConvertJobId = :jobId",
      ConditionExpression: "dispatchId = :dispatch",
      ExpressionAttributeValues: { ":jobId": job.Job.Id, ":dispatch": dispatchId }
    }));
  } catch {
    console.warn("Unable to record MediaConvert job ID", { postId, jobId: job.Job.Id });
  }
}

async function processImages(
  post: Record<string, unknown>,
  media: ImagePostMedia[]
) {
  const processedMedia = [];
  const batch = imageBatch(`posts/processed/images-v2/${post.profileId}/${post.postId}`);
  for (const item of media) {
    const { source } = await loadImage(mediaBucketName, item.originalKey);
    const processed = await source
      .rotate()
      .resize({ width: 1080, height: 1920, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer({ resolveWithObject: true });
    const processedKey = batch.add(`${item.position}.jpg`, processed.data, "image/jpeg");
    let previewImage;
    if (item.position === 0) {
      const { data, info } = await renderPreviewImage(processed.data);
      previewImage = {
        key: batch.add("0-preview.webp", data, "image/webp"),
        width: info.width,
        height: info.height
      };
    }

    processedMedia.push({
      ...item,
      processedKey,
      previewImage,
      width: processed.info.width,
      height: processed.info.height
    });
  }
  await batch.save(mediaBucketName);
  if (!await publishPost(postsTableName, post, processedMedia)) {
    await batch.discardUnpublished(mediaBucketName);
  }
}

async function processPost(postId: string, attempt: number, ticket?: string) {
  const post = await processingMedia(postsTableName, { postId }, ticket);

  if (!post || post.postId !== postId || post.status !== "PROCESSING" || post.mediaConvertJobId) {
    return;
  }

  let unavailable = false;
  try {
    if (post.dispatchId) {
      // The prior invocation could have timed out after claiming dispatch.
      // EventBridge normally finishes this job independently. Avoid billing
      // twice on redelivery and fail a stale claim if there is no completion.
      if (Date.now() - Date.parse(post.updatedAt) < 25 * 60_000) return;
      throw new Error("No confirmation from the video processor.");
    }
    const profile = await getProfileById(requireEnv("PROFILES_TABLE_NAME"), post.profileId);
    if (!profile || (post.userId !== undefined && post.userId !== profile.userId)) {
      unavailable = true;
      throw new Error("Creator unavailable.");
    }
    const media = (post.media as (ImagePostMedia | VideoPostMedia)[]).sort(
      (left, right) => left.position - right.position
    );

    if (media.length === 1 && media[0]?.type === "VIDEO") {
      await submitVideoJob(post, media[0]);
      return;
    }

    if (!media.length || !media.every(item => item.type === "IMAGE")) {
      throw new Error("Invalid post media.");
    }
    await processImages(post, media);
  } catch (error) {
    if (error instanceof Error && error.name === "ConditionalCheckFailedException") return;
    if (shouldRetry(error, attempt)) throw error;
    try {
      await documentClient.send(new UpdateCommand({
        TableName: postsTableName,
        Key: { PK: `POST#${postId}`, SK: "METADATA" },
        UpdateExpression:
          "SET #status = :failed, failedAt = :updatedAt, failureReason = :failureReason, " +
          "updatedAt = :updatedAt, version = if_not_exists(version, :zero) + :one",
        ConditionExpression: "#status = :processing AND profileId = :owner" +
          (unavailable ? " AND attribute_not_exists(dispatchId)" : ""),
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: {
          ":processing": "PROCESSING",
          ":owner": post.profileId,
          ":failed": "FAILED",
          ":failureReason": error instanceof Error ? error.message : "Media processing failed.",
          ":updatedAt": new Date().toISOString(),
          ":zero": 0,
          ":one": 1
        }
      }));
    } catch (updateError) {
      if (updateError instanceof Error && updateError.name === "ConditionalCheckFailedException") return;
      throw updateError;
    }

    if (!unavailable) throw error;
  }
}

export async function handler(event: SQSEvent) {
  return processMediaBatch(event, async (body, attempt) => {
    const { postId, queueTicket } = JSON.parse(body) as { postId: string; queueTicket?: string };
    await processPost(postId, attempt, queueTicket);
  });
}
