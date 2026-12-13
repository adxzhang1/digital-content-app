import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2
} from "aws-lambda";
import { BatchGetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import {
  authErrorResponse,
  requireOnboardedUser
} from "../lib/auth.js";
import { documentClient } from "../lib/dynamodb.js";
import { requireEnv } from "../lib/env.js";
import type { PreviewImage } from "../lib/preview-image.js";
import { json } from "../lib/http.js";
import { getMediaSigningConfig } from "../lib/media-config.js";
import { getSignedProcessedMediaUrl } from "../lib/posts.js";
import { getProfileByUsername } from "../lib/profiles.js";

const postsTableName = requireEnv("POSTS_TABLE_NAME");
const profilesTableName = requireEnv("PROFILES_TABLE_NAME");
const mediaSigningConfig = getMediaSigningConfig();

type RawPost = Record<string, unknown>;

type RawMedia = {
  previewImage?: PreviewImage;
  gridPreview?: PreviewImage; // Earlier uploads
  mediaId?: unknown;
  position?: unknown;
  type?: unknown;
  processedKey?: unknown;
  thumbnailKey?: unknown;
  width?: unknown;
  height?: unknown;
};

const toThumbnailResponse = async (media: unknown) => {
  if (!Array.isArray(media) || media.length === 0) {
    return null;
  }

  const thumbnail = [...(media as RawMedia[])].sort(
    (left, right) => Number(left.position ?? 0) - Number(right.position ?? 0)
  )[0];

  const preview = thumbnail?.previewImage ?? thumbnail?.gridPreview;
  const thumbnailKey = preview?.key ?? thumbnail?.thumbnailKey ?? thumbnail?.processedKey;

  if (!thumbnailKey) {
    return null;
  }

  return {
    mediaId: String(thumbnail.mediaId),
    position: Number(thumbnail.position ?? 0),
    type: String(thumbnail.type ?? "IMAGE"),
    url: await getSignedProcessedMediaUrl(mediaSigningConfig, thumbnailKey),
    width: Number(preview?.width ?? thumbnail.width ?? 0),
    height: Number(preview?.height ?? thumbnail.height ?? 0)
  };
};

const toPostSummaryResponse = async (post: RawPost) => ({
  postId: String(post.postId),
  profileId: String(post.profileId),
  caption: String(post.caption ?? ""),
  status: String(post.status ?? "READY"),
  thumbnail: await toThumbnailResponse(post.media),
  mediaCount: Array.isArray(post.media) ? post.media.length : 0,
  createdAt: String(post.createdAt),
  likeCount: Number(post.likeCount ?? 0)
});

export async function handler(
  event: APIGatewayProxyEventV2
): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    requireOnboardedUser(event);
  } catch (error) {
    const response = authErrorResponse(error);

    if (response) {
      return response;
    }

    throw error;
  }

  const username = event.pathParameters?.username?.trim().toLowerCase();

  if (!username) {
    return json(400, {
      code: "USERNAME_REQUIRED",
      message: "Username is required."
    });
  }

  const profile = await getProfileByUsername(profilesTableName, username);

  if (!profile) {
    return json(404, {
      code: "PROFILE_NOT_FOUND",
      message: "Profile not found."
    });
  }

  const profileId = String(profile.profileId);

  const thumbnailIds = event.queryStringParameters?.thumbnailIds;
  if (thumbnailIds !== undefined) {
    const ids = thumbnailIds.split(",");
    if (ids.length > 24 || ids.some(id => !/^[a-zA-Z0-9_-]{1,100}$/.test(id))) {
      return json(400, { code: "INVALID_POST_IDS", message: "Expected 1 to 24 post IDs." });
    }

    // Read only requested records. BatchGet does not preserve request order.
    const batch = await documentClient.send(new BatchGetCommand({
      RequestItems: {
        [postsTableName]: {
          Keys: [...new Set(ids)].map(id => ({ PK: `POST#${id}`, SK: "METADATA" })),
          ProjectionExpression: "postId, profileId, #status, #media",
          ExpressionAttributeNames: { "#status": "status", "#media": "media" },
          ConsistentRead: true
        }
      }
    }));

    const posts = batch.Responses?.[postsTableName] ?? [];
    // DynamoDB can return a partial result. Only retry the unprocessed keys.
    const remaining = batch.UnprocessedKeys?.[postsTableName];
    if (remaining?.Keys?.length) {
      const retry = await documentClient.send(new BatchGetCommand({
        RequestItems: { [postsTableName]: remaining }
      }));
      posts.push(...(retry.Responses?.[postsTableName] ?? []));
    }
    const visible = posts.filter(post =>
      post.profileId === profileId && post.status === "READY"
    );
    return json(200, {
      thumbnails: await Promise.all(visible.map(async post => ({
        postId: post.postId,
        thumbnail: await toThumbnailResponse(post.media)
      })))
    });
  }

  const result = await documentClient.send(
    new QueryCommand({
      TableName: postsTableName,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :profileId",
      ExpressionAttributeValues: {
        ":profileId": `PROFILE#${profileId}`
      },
      ProjectionExpression:
        "postId, profileId, caption, #status, #media, createdAt, likeCount",
      ExpressionAttributeNames: {
        "#status": "status",
        "#media": "media"
      },
      ScanIndexForward: false
    })
  );

  return json(200, {
    posts: await Promise.all(result.Items?.map(toPostSummaryResponse) ?? [])
  });
}
