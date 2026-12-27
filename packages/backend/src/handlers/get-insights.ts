import { QueryCommand, type QueryCommandOutput } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { authErrorResponse, requireOnboardedUser } from "../lib/auth.js";
import { batchRead } from "../lib/batch-read.js";
import { documentClient } from "../lib/dynamodb.js";
import { requireEnv } from "../lib/env.js";
import { json } from "../lib/http.js";
import { getMediaSigningConfig } from "../lib/media-config.js";
import { visibilityOf } from "../lib/post-visibility.js";
import { publicPreviewOf } from "../lib/public-preview.js";
import { getSignedProcessedMediaUrl } from "../lib/posts.js";
import { hasActiveOwner } from "../lib/profiles.js";

const maxPosts = 100;
type Post = Record<string, unknown>;

// The GSI supplies order, never authority. Check current ownership, publication
// and key identity on the base table before including even restricted captions.
async function recentPosts(profileId: string) {
  const table = requireEnv("POSTS_TABLE_NAME");
  const partition = `PROFILE#${profileId}`;
  const posts: Post[] = [];
  const seen = new Set<string>();
  let cursor: QueryCommandOutput["LastEvaluatedKey"];

  for (let page = 0; page < 2; page++) {
    // A full first page can still be the last one. Look ahead by one on the
    // second request while allowing stale or missing entries to be replaced.
    const result: QueryCommandOutput = await documentClient.send(new QueryCommand({
      TableName: table,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :profile",
      ExpressionAttributeValues: { ":profile": partition },
      ProjectionExpression: "PK, GSI1SK",
      ScanIndexForward: false,
      Limit: Math.min(maxPosts, maxPosts - posts.length + 1),
      ExclusiveStartKey: cursor
    }));

    const candidates = result.Items ?? [];
    const keys = candidates.map(({ PK }) => ({ PK, SK: "METADATA" }));
    const current = await batchRead(table, keys);
    const byKey = new Map(current.map(post => [post.PK, post]));
    for (const { PK, GSI1SK } of candidates) {
      const post = byKey.get(PK);
      if (seen.has(PK) || !post || post.profileId !== profileId || post.status !== "READY" ||
          post.SK !== "METADATA" || post.GSI1PK !== partition || post.GSI1SK !== GSI1SK ||
          typeof post.postId !== "string" || PK !== `POST#${post.postId}` ||
          typeof post.createdAt !== "string") continue;
      if (posts.length === maxPosts) return { posts, partial: true };
      seen.add(PK);
      posts.push(post);
    }
    cursor = result.LastEvaluatedKey;
    if (!cursor) break;
  }
  return { posts, partial: Boolean(cursor) };
}

type Cover = {
  position?: number;
  type?: string;
  previewImage?: { key?: string };
  gridPreview?: { key?: string };
  thumbnailKey?: string;
  processedKey?: string;
};

async function insight(post: Post) {
  const media = Array.isArray(post.media) ? post.media as Cover[] : [];
  const cover = media.find(item => item.position === 0) ?? media[0];
  const key = cover?.previewImage?.key ?? cover?.gridPreview?.key ??
    cover?.thumbnailKey ?? cover?.processedKey;
  return {
    postId: post.postId,
    createdAt: post.createdAt,
    visibility: visibilityOf(post),
    caption: String(post.caption ?? ""),
    publicPreview: publicPreviewOf(post),
    mediaType: cover?.type === "VIDEO" ? "VIDEO" : "IMAGE",
    likeCount: Number(post.likeCount ?? 0),
    commentCount: Number(post.commentCount ?? 0),
    thumbnailUrl: key ? await getSignedProcessedMediaUrl(getMediaSigningConfig(), key) : undefined
  };
}

export async function handler(event: APIGatewayProxyEventV2) {
  let owner;
  try {
    owner = requireOnboardedUser(event);
  } catch (error) {
    const response = authErrorResponse(error);
    if (response) return response;
    throw error;
  }

  if (!await hasActiveOwner(requireEnv("PROFILES_TABLE_NAME"), owner)) {
    return json(404, { code: "PROFILE_NOT_FOUND", message: "Profile not found." });
  }
  const asOf = new Date().toISOString();
  const { posts, partial } = await recentPosts(owner.profileId);
  return json(200, { asOf, partial, posts: await Promise.all(posts.map(insight)) });
}
