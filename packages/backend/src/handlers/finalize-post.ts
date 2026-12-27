import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2
} from "aws-lambda";
import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { SendMessageCommand } from "@aws-sdk/client-sqs";
import { z } from "zod";
import {
  authErrorResponse,
  requireVerifiedCreator,
  userOwnsProfile
} from "../lib/auth.js";
import { documentClient } from "../lib/dynamodb.js";
import { requireEnv } from "../lib/env.js";
import { publishAudiences } from "../lib/post-visibility.js";
import { publicPreviewSchema, supportsPublicPreview } from "../lib/public-preview.js";
import { canSellMembership } from "../lib/entitlements.js";
import { getMediaSigningConfig } from "../lib/media-config.js";
import { sqsClient } from "../lib/sqs.js";
import { json, parseJsonBody } from "../lib/http.js";
import { toPostResponse } from "../lib/posts.js";
import { hasActiveOwner } from "../lib/profiles.js";

const postsTableName = requireEnv("POSTS_TABLE_NAME");
const postProcessingQueueUrl = requireEnv("POST_PROCESSING_QUEUE_URL");

const imageMediaSchema = z.object({
  mediaId: z.string().trim().min(1, "Media id is required."),
  position: z.number().int().min(0).max(9),
  type: z.literal("IMAGE"),
  originalKey: z.string().trim().min(1, "Original key is required."),
  contentType: z.enum(["image/jpeg", "image/png", "image/webp"])
});

const videoMediaSchema = z.object({
  mediaId: z.string().trim().min(1, "Media id is required."),
  position: z.literal(0),
  type: z.literal("VIDEO"),
  originalKey: z.string().trim().min(1, "Original key is required."),
  contentType: z.enum(["video/mp4", "video/quicktime", "video/webm"])
});

const mediaSchema = z.union([imageMediaSchema, videoMediaSchema]);

const finalizePostSchema = z.object({
  postId: z.string().trim().regex(/^post_[a-f0-9-]{36}$/),
  profileId: z.string().trim().min(1).max(100),
  caption: z.string().trim().max(2200).default(""),
  publicPreview: publicPreviewSchema.optional(),
  visibility: z.enum(publishAudiences),
  media: z.array(mediaSchema).min(1).max(10)
}).refine(post => !post.publicPreview || supportsPublicPreview(post.visibility), {
  message: "Only follower and member posts can have a public preview."
});

export async function handler(
  event: APIGatewayProxyEventV2
): Promise<APIGatewayProxyStructuredResultV2> {
  let body: unknown;

  try {
    body = parseJsonBody(event);
  } catch {
    return json(400, {
      code: "INVALID_JSON",
      message: "Request body must be valid JSON."
    });
  }

  const parsedBody = finalizePostSchema.safeParse(body);

  if (!parsedBody.success) {
    return json(400, {
      code: "INVALID_POST",
      message: parsedBody.error.issues[0]?.message ?? "Invalid post payload."
    });
  }

  const { postId, profileId, caption, publicPreview, visibility, media } = parsedBody.data;
  let authenticatedUser;

  try {
    authenticatedUser = requireVerifiedCreator(event);
  } catch (error) {
    const response = authErrorResponse(error);

    if (response) {
      return response;
    }

    throw error;
  }

  if (!userOwnsProfile(authenticatedUser, profileId)) {
    return json(403, {
      code: "PROFILE_ACCESS_DENIED",
      message: "Only the profile owner can finalize posts."
    });
  }

  if (!await hasActiveOwner(requireEnv("PROFILES_TABLE_NAME"), authenticatedUser)) {
    return json(404, { code: "PROFILE_NOT_FOUND", message: "Profile not found." });
  }

  if (visibility === "MEMBERS" && !await canSellMembership(profileId)) {
    return json(403, {
      code: "MEMBERSHIPS_UNAVAILABLE",
      message: "Connect your payment account before publishing members-only content."
    });
  }

  const createdAt = new Date().toISOString();
  const post = {
    postId,
    profileId,
    caption,
    publicPreview,
    visibility,
    status: "PROCESSING",
    media,
    createdAt,
    updatedAt: createdAt,
    likeCount: 0
  };

  try {
    // Match the full ordered list issued by the server. Comparing just a
    // filename prefix would allow invented uploads to bypass video budgets.
    await documentClient.send(new UpdateCommand({
      TableName: postsTableName,
      Key: { PK: `POST#${postId}`, SK: "METADATA" },
      ConditionExpression:
        "#status = :uploading AND profileId = :owner AND #media = :media AND expiresAt > :now",
      UpdateExpression:
        "SET #status = :processing, #visibility = :visibility, caption = :caption, " +
        (publicPreview ? "publicPreview = :publicPreview, " : "") +
        "createdAt = :created, updatedAt = :created, version = :one, likeCount = :zero REMOVE expiresAt",
      ExpressionAttributeNames: {
        "#status": "status", "#visibility": "visibility", "#media": "media"
      },
      ExpressionAttributeValues: {
        ":uploading": "UPLOADING", ":owner": profileId, ":media": media,
        ":now": Math.floor(Date.now() / 1000), ":processing": "PROCESSING",
        ...(publicPreview && { ":publicPreview": publicPreview }),
        ":visibility": visibility, ":caption": caption, ":created": createdAt, ":one": 1, ":zero": 0
      }
    }));
  } catch (error) {
    if (error instanceof Error && error.name === "ConditionalCheckFailedException") {
      return json(409, {
        code: "INVALID_RESERVATION",
        message: "Upload details changed, expired or have already been submitted."
      });
    }
    throw error;
  }

  try {
    await sqsClient.send(
      new SendMessageCommand({
        QueueUrl: postProcessingQueueUrl,
        MessageBody: JSON.stringify({
          postId
        })
      })
    );
  } catch {
    // Never leave the composer polling a post that couldn't be queued.
    await documentClient.send(new UpdateCommand({
      TableName: postsTableName,
      Key: { PK: `POST#${postId}`, SK: "METADATA" },
      UpdateExpression: "SET #status = :failed, updatedAt = :now",
      ConditionExpression: "#status = :processing",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: { ":failed": "FAILED", ":processing": "PROCESSING", ":now": new Date().toISOString() }
    }));
    return json(500, {
      code: "POST_FINALIZE_FAILED",
      message: "Could not finalize post."
    });
  }

  return json(201, {
    post: await toPostResponse(post, getMediaSigningConfig())
  });
}
