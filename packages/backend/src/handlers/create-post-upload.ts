import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2
} from "aws-lambda";
import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { maxImageBytes, maxVideoBytes, reservationError, reserveUpload, uploadOwnerCheck, uploadQuotas } from "../lib/upload-quota.js";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import {
  authErrorResponse,
  requireVerifiedCreator,
  userOwnsProfile
} from "../lib/auth.js";
import { requireEnv } from "../lib/env.js";
import { s3Client } from "../lib/s3.js";
import { json, parseJsonBody } from "../lib/http.js";

const mediaBucketName = requireEnv("MEDIA_BUCKET_NAME");

const imageContentTypeSchema = z.enum(["image/jpeg", "image/png", "image/webp"]);
const videoContentTypeSchema = z.enum([
  "video/mp4",
  "video/quicktime",
  "video/webm"
]);

const mediaSchema = z.object({
  contentType: z.union([imageContentTypeSchema, videoContentTypeSchema]),
  sizeBytes: z.number().int().positive()
});

const uploadRequestSchema = z
  .object({
    profileId: z.string().trim().min(1, "Profile id is required."),
    media: z.array(mediaSchema).min(1).max(10)
  })
  .superRefine((value, context) => {
    const videoItems = value.media.filter((item) =>
      videoContentTypeSchema.safeParse(item.contentType).success
    );

    if (videoItems.length > 0 && value.media.length !== 1) {
      context.addIssue({
        code: "custom",
        message: "A video must be the only media item in a post."
      });
    }

    if (value.media.some(item => item.contentType.startsWith("image/") && item.sizeBytes > maxImageBytes)) {
      context.addIssue({
        code: "custom",
        message: "Each image must be 10 MB or smaller."
      });
    }

    const videoItem = videoItems[0];

    if (
      videoItem &&
      (!videoItem.sizeBytes || videoItem.sizeBytes > maxVideoBytes)
    ) {
      context.addIssue({
        code: "custom",
        message: "Video must be 50 MB or smaller."
      });
    }
  });

const extensionByContentType = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm"
} as const;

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

  const parsedBody = uploadRequestSchema.safeParse(body);

  if (!parsedBody.success) {
    return json(400, {
      code: "INVALID_UPLOAD_REQUEST",
      message:
        parsedBody.error.issues[0]?.message ?? "Invalid upload payload."
    });
  }

  const { profileId, media: mediaItems } = parsedBody.data;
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
      message: "Only the profile owner can create uploads."
    });
  }

  const postId = `post_${uuidv7()}`;
  const reserved = mediaItems.map(({ contentType }, position) => {
    const mediaId = `m_${uuidv7()}`;
    const extension = extensionByContentType[contentType];
    return {
      mediaId,
      position,
      contentType,
      type: contentType.startsWith("video/") ? "VIDEO" : "IMAGE",
      originalKey: `posts/original-v2/${profileId}/${postId}/${position}-${mediaId}.${extension}`
    };
  });

  // Finalization must match this exact one-use reservation. A caller cannot
  // invent post IDs, switch from image to video or reference another upload.
  try {
    await reserveUpload(new TransactWriteCommand({
      TransactItems: [
        {
          Put: {
            TableName: requireEnv("POSTS_TABLE_NAME"),
            Item: {
              PK: `POST#${postId}`,
              SK: "METADATA",
              postId,
              profileId,
              userId: authenticatedUser.userId,
              status: "UPLOADING",
              media: reserved,
              expiresAt: Math.floor(Date.now() / 1000) + 3600
            },
            ConditionExpression: "attribute_not_exists(PK)"
          }
        },
        uploadOwnerCheck(authenticatedUser),
        ...uploadQuotas(profileId, reserved[0].type === "VIDEO"
          ? { type: "VIDEO" }
          : { type: "POST", imageBytes: mediaItems.reduce((sum, file) => sum + file.sizeBytes, 0) })
      ]
    }));
  } catch (error) {
    const limited = reservationError(error);
    if (limited) return limited;
    throw error;
  }

  const media = await Promise.all(reserved.map(async item => ({
    ...item,
    upload: await createPresignedPost(s3Client, {
      Bucket: mediaBucketName,
      Key: item.originalKey,
      Conditions: [
        ["content-length-range", 1, mediaItems[item.position].sizeBytes],
        ["eq", "$Content-Type", item.contentType]
      ],
      Fields: { "Content-Type": item.contentType },
      Expires: 900
    })
  })));

  return json(200, { postId, media });
}
