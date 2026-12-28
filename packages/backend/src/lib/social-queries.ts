import { batchRead } from "./batch-read.js";
import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { OnboardedUser } from "./auth.js";
import { documentClient } from "./dynamodb.js";
import { requireEnv } from "./env.js";
import { getMediaSigningConfig } from "./media-config.js";
import { batchPostAccess, visibilityOf } from "./post-access.js";
import { getSignedProcessedMediaUrl } from "./posts.js";
import { activeProfiles } from "./profiles.js";

const postsTable = requireEnv("POSTS_TABLE_NAME");
const profilesTable = requireEnv("PROFILES_TABLE_NAME");

// A cursor is only a sort-key suffix. The server always derives the partition
// and record type, even if a client replays another user's cursor.
async function page(PK: string, prefix: string, cursor?: string) {
  const { Items, LastEvaluatedKey } = await documentClient.send(new QueryCommand({
    TableName: postsTable,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
    ExpressionAttributeValues: { ":pk": PK, ":prefix": prefix },
    ExclusiveStartKey: cursor ? { PK, SK: prefix + cursor } : undefined,
    ConsistentRead: true,
    ScanIndexForward: false,
    Limit: 24
  }));
  return {
    items: Items ?? [],
    nextCursor: LastEvaluatedKey?.SK.slice(prefix.length) as string | undefined
  };
}

// Each call is bounded to one page, and one lookup per distinct record.
async function metadata(table: string, keys: string[]) {
  const items = await batchRead(table, keys.map(PK => ({ PK, SK: "METADATA" })));
  return new Map(items.map(item => [item.PK, item]));
}

async function profilesFor(items: Record<string, unknown>[]) {
  const ids = items.flatMap(item => typeof item.profileId === "string" ? [item.profileId] : []);
  const profiles = await activeProfiles(profilesTable, ids, ["username", "displayName"]);
  return new Map(profiles.map(profile => [profile.profileId, profile]));
}

export async function listComments(
  viewer: OnboardedUser,
  post: Record<string, unknown>,
  cursor?: string
) {
  const { items, nextCursor } = await page("POST#" + post.postId, "COMMENT#", cursor);
  const profiles = await profilesFor(items);
  return {
    comments: items.filter(item => profiles.has(item.profileId)).map(item => {
      const profile = profiles.get(item.profileId)!;
      return {
        commentId: item.commentId,
        body: item.body,
        createdAt: item.createdAt,
        username: profile.username,
        displayName: profile.displayName,
        canDelete: viewer.profileId === item.profileId || viewer.profileId === post.profileId
      };
    }),
    commentCount: Number(post.commentCount ?? 0),
    nextCursor
  };
}

type Cover = {
  previewImage?: { key: string };
  gridPreview?: { key: string };
  thumbnailKey?: string;
  processedKey?: string;
};

// A bookmark is only a pointer. Always re-check both status and entitlement
// before resolving it, including after deletion or membership expiry.
export async function listSaved(viewer: OnboardedUser, cursor?: string) {
  const { items, nextCursor } = await page("USER#" + viewer.userId, "SAVED#", cursor);
  const found = await metadata(postsTable, items.map(item => "POST#" + item.postId));
  const posts = [...found.values()].filter(post => post.status === "READY");
  const access = await batchPostAccess(viewer, posts);
  const visible = new Map(posts.filter((_, i) => access[i]).map(post => [post.postId, post]));
  const profiles = await profilesFor([...visible.values()]);
  const saved = await Promise.all(items.map(async ({ postId }) => {
    const post = visible.get(postId);
    if (!post || typeof post.profileId !== "string") return { postId };
    const profile = profiles.get(post.profileId);
    if (!profile) return { postId };
    const cover = (post.media as Cover[] | undefined)?.[0];
    const key = cover?.previewImage?.key ?? cover?.gridPreview?.key ??
      cover?.thumbnailKey ?? cover?.processedKey;
    return {
      postId,
      caption: post.caption,
      visibility: visibilityOf(post),
      username: profile.username,
      thumbnail: key ? await getSignedProcessedMediaUrl(getMediaSigningConfig(), key) : undefined
    };
  }));
  return { saved, nextCursor };
}
