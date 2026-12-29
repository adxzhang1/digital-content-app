import { recordIdPattern } from "@digital-content/core/ids";
import { batchRead } from "../lib/batch-read.js";
import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { withAuthErrors } from "../lib/auth.js";
import { batchPostAccess, postViewer } from "../lib/post-access.js";
import { postCover } from "../lib/post-cover.js";
import { visibilityOf } from "../lib/post-visibility.js";
import { documentClient } from "../lib/dynamodb.js";
import { requireEnv } from "../lib/env.js";
import { json } from "../lib/http.js";
import { getMediaSigningConfig } from "../lib/media-config.js";
import { getSignedProcessedMediaUrl } from "../lib/media-signer.js";
import { getProfileByUsername } from "../lib/profiles.js";
import { publicPreviewOf } from "../lib/public-preview.js";
import { membershipPlan } from "../lib/entitlements.js";

const postsTableName = requireEnv("POSTS_TABLE_NAME");
const profilesTableName = requireEnv("PROFILES_TABLE_NAME");
const mediaSigningConfig = getMediaSigningConfig();

type RawPost = Record<string, unknown>;

async function toThumbnailResponse(media: unknown) {
  const cover = postCover(media);
  if (!cover?.key) return null;
  const { mediaId, position, type, width, height, key } = cover;
  const url = await getSignedProcessedMediaUrl(mediaSigningConfig, key);
  return { mediaId, position, type, url, width, height };
}

const toPostSummaryResponse = async (post: RawPost, allowed: boolean) => ({
  visibility: visibilityOf(post),
  locked: !allowed,
  postId: String(post.postId),
  profileId: String(post.profileId),
  caption: allowed ? String(post.caption ?? "") : "",
  publicPreview: publicPreviewOf(post),
  membershipPlan: membershipPlan(post.visibility),
  status: String(post.status ?? "READY"),
  thumbnail: allowed ? await toThumbnailResponse(post.media) : null,
  mediaCount: Array.isArray(post.media) ? post.media.length : 0,
  createdAt: String(post.createdAt),
  commentCount: allowed ? Number(post.commentCount ?? 0) : 0,
  likeCount: allowed ? Number(post.likeCount ?? 0) : 0
});

export const handler = withAuthErrors(async event => {
  const viewer = postViewer(event);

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
    if (ids.length > 24 || ids.some(id => !recordIdPattern.test(id))) {
      return json(400, { code: "INVALID_POST_IDS", message: "Expected 1 to 24 post IDs." });
    }
    const posts = await loadPosts(profileId, ids);
    const allowed = await batchPostAccess(viewer, posts);
    return json(200, {
      thumbnails: await Promise.all(posts.filter((_, i) => allowed[i]).map(async post => ({
        postId: post.postId,
        thumbnail: await toThumbnailResponse(post.media)
      })))
    });
  }

  const cursor = event.queryStringParameters?.cursor;
  if (cursor !== undefined && !/^POST#\d{4}-\d\d-\d\dT[\d:.]+Z#[a-zA-Z0-9_-]{1,100}$/.test(cursor)) {
    return json(400, { code: "INVALID_CURSOR", message: "Invalid page cursor." });
  }

  // Read just the IDs from the eventual index, then re-check current status
  // on the base table before signing anything, including after a deletion.
  const page = await documentClient.send(new QueryCommand({
    TableName: postsTableName,
    IndexName: "GSI1",
    KeyConditionExpression: "GSI1PK = :profileId" + (cursor ? " AND GSI1SK < :cursor" : ""),
    ExpressionAttributeValues: {
      ":profileId": `PROFILE#${profileId}`,
      ...(cursor && { ":cursor": cursor })
    },
    ProjectionExpression: "postId",
    ScanIndexForward: false,
    Limit: 36
  }));
  const posts = await loadPosts(profileId, (page.Items ?? []).map(item => item.postId));
  const allowed = await batchPostAccess(viewer, posts);
  return json(200, {
    posts: await Promise.all(posts.map((post, i) => toPostSummaryResponse(post, allowed[i]))),
    nextCursor: page.LastEvaluatedKey?.GSI1SK
  });
});

async function loadPosts(profileId: string, ids: string[]) {
  if (!ids.length) return [];
  const records = new Map<string, RawPost>();
  const unique = [...new Set(ids)];
  const keys = unique.map(id => ({ PK: `POST#${id}`, SK: "METADATA" }));
  for (const post of await batchRead(postsTableName, keys)) {
    if (post.profileId === profileId && post.status === "READY" && typeof post.postId === "string") {
      records.set(post.postId, post);
    }
  }
  return unique.map(id => records.get(id)).filter((post): post is RawPost => post !== undefined);
}
