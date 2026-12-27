import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2
} from "aws-lambda";
import { z } from "zod";
import {
  authErrorResponse,
  requireVerifiedCreator,
  userOwnsProfile
} from "../lib/auth.js";
import { requireEnv } from "../lib/env.js";
import { publishAudiences } from "../lib/post-visibility.js";
import { publicPreviewSchema, supportsPublicPreview } from "../lib/public-preview.js";
import { canSellMembership } from "../lib/entitlements.js";
import { getMediaSigningConfig } from "../lib/media-config.js";
import { queueMedia, queueProblem } from "../lib/media-handoff.js";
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
  const result = await queueMedia({
    table: postsTableName, queue: postProcessingQueueUrl, job: { postId }, owner: profileId,
    // Match the complete ordered list to enforce video and image budgets.
    // Never let a second submission change a potentially in-flight audience.
    condition: "#media = :media AND expiresAt > :now AND postId = :post AND " +
      "(attribute_not_exists(userId) OR userId = :user) AND " +
      "(attribute_not_exists(queueTicket) OR (#visibility = :visibility AND caption = :caption AND " +
      (publicPreview ? "publicPreview = :publicPreview" : "attribute_not_exists(publicPreview)") + "))",
    assignments: "#visibility = :visibility, caption = :caption, userId = :user, " +
      (publicPreview ? "publicPreview = :publicPreview, " : "") +
      "createdAt = if_not_exists(createdAt, :created), updatedAt = :created, version = :one, likeCount = :zero",
    names: { "#visibility": "visibility", "#media": "media" },
    values: {
      ":media": media, ":post": postId, ":user": authenticatedUser.userId,
      ...(publicPreview && { ":publicPreview": publicPreview }),
      ":visibility": visibility, ":caption": caption, ":created": createdAt, ":one": 1, ":zero": 0
    }
  });
  if (result.status === "conflict") {
    return json(409, {
      code: "INVALID_RESERVATION",
      message: "Upload details changed, expired or have already been submitted."
    });
  }
  if (result.status !== "queued") return queueProblem(result.status);

  const post = {
    postId, profileId, caption, publicPreview, visibility, media, likeCount: 0,
    status: "PROCESSING", createdAt: result.createdAt ?? createdAt, updatedAt: createdAt
  };
  return json(201, { post: await toPostResponse(post, getMediaSigningConfig()) });
}
