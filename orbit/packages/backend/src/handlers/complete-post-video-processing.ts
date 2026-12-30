import type { EventBridgeEvent } from "aws-lambda";
import type { JobStatus } from "@aws-sdk/client-mediaconvert";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { publishPost } from "../lib/publish-post.js";
import { savePreviewImage } from "../lib/preview-image.js";
import { s3Client } from "../lib/s3.js";
import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "../lib/dynamodb.js";
import { requireEnv } from "../lib/env.js";

const mediaBucketName = requireEnv("MEDIA_BUCKET_NAME");
const postsTableName = requireEnv("POSTS_TABLE_NAME");

type MediaConvertJobDetail = {
  status?: JobStatus;
  jobId?: string;
  userMetadata?: {
    postId?: string;
    dispatchId?: string;
    bucket?: string;
  };
  errorMessage?: string;
};

const getPostId = (detail: MediaConvertJobDetail) => detail.userMetadata?.postId;

async function getPost(postId: string) {
  const result = await documentClient.send(
    new GetCommand({
      TableName: postsTableName,
      ConsistentRead: true,
      Key: {
        PK: `POST#${postId}`,
        SK: "METADATA"
      }
    })
  );

  return result.Item;
}

async function markPostReady(post: Record<string, unknown>, postId: string) {
  if (!Array.isArray(post.media)) return;
  const posterKey = post.media?.[0]?.thumbnailKey;
  if (typeof posterKey !== "string") return;
  const media = post.media;
  try {
    const poster = await s3Client.send(new GetObjectCommand({
      Bucket: mediaBucketName,
      Key: posterKey
    }));
    if (!poster.Body) throw new Error("Missing video poster.");
    const previewImage = await savePreviewImage(
      mediaBucketName, posterKey, await poster.Body.transformToByteArray()
    );
    media[0] = { ...media[0], previewImage };
  } catch (error) {
    // A usable video should still publish with its existing JPEG poster.
    console.warn("Could not create video preview image.", { postId, error });
  }

  await publishPost(postsTableName, { ...post, postId }, media);
}

async function markPostFailed({
  failureReason,
  postId
}: {
  failureReason: string;
  postId: string;
}) {
  const now = new Date().toISOString();

  await documentClient.send(
    new UpdateCommand({
      TableName: postsTableName,
      Key: {
        PK: `POST#${postId}`,
        SK: "METADATA"
      },
      UpdateExpression:
        "SET #status = :failed, failedAt = :now, failureReason = :failureReason, updatedAt = :now, version = if_not_exists(version, :zero) + :one",
      ConditionExpression: "#status = :processing",
      ExpressionAttributeNames: {
        "#status": "status"
      },
      ExpressionAttributeValues: {
        ":processing": "PROCESSING",
        ":failed": "FAILED",
        ":failureReason": failureReason,
        ":now": now,
        ":zero": 0,
        ":one": 1
      }
    })
  );
}

export async function handler(
  event: EventBridgeEvent<"MediaConvert Job State Change", MediaConvertJobDetail>
) {
  const postId = getPostId(event.detail);

  const bucket = event.detail.userMetadata?.bucket;
  if (!postId || (bucket && bucket !== mediaBucketName)) {
    return;
  }

  try {
    const post = await getPost(postId);
    if (post?.status !== "PROCESSING" || !post.media?.[0]?.thumbnailKey) return;
    if (post.mediaConvertJobId && post.mediaConvertJobId !== event.detail.jobId) return;
    if (post.dispatchId && post.dispatchId !== event.detail.userMetadata?.dispatchId) return;
    if (event.detail.status === "COMPLETE") {
      await markPostReady(post, postId);
      return;
    }

    if (event.detail.status === "ERROR" || event.detail.status === "CANCELED") {
      await markPostFailed({
        failureReason: event.detail.status === "CANCELED"
          ? "Video processing was canceled."
          : event.detail.errorMessage ?? "Video processing failed.",
        postId
      });
    }
  } catch (error) {
    if (
      error instanceof Error &&
      error.name === "ConditionalCheckFailedException"
    ) {
      return;
    }

    throw error;
  }
}
