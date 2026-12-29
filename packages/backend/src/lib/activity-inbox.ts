import { recordIdPattern } from "@digital-content/core/ids";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { GetCommand, QueryCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { activityIdPattern, activityPrefix, inboxKey, readKey } from "./activity.js";
import { batchRead } from "./batch-read.js";
import { documentClient } from "./dynamodb.js";
import { requireEnv } from "./env.js";
import { getMediaSigningConfig } from "./media-config.js";
import { readNotice, type ModerationNotice } from "./moderation-notice.js";
import { activeProfiles, toProfileResponse } from "./profiles.js";

const posts = requireEnv("POSTS_TABLE_NAME");
const recordId = z.string().regex(recordIdPattern);
const entry = z.intersection(z.object({
  id: z.string().regex(activityIdPattern),
  actorProfileId: recordId,
  actorUserId: recordId,
  createdAt: z.iso.datetime(),
  expiresAt: z.number()
}), z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("FOLLOW") }),
  z.object({ kind: z.literal("LIKE"), postId: recordId }),
  z.object({ kind: z.literal("COMMENT"), postId: recordId })
]));
type Event = z.infer<typeof entry>;
type RecordMap = Map<string, Record<string, unknown>>;
type Key = { PK: string; SK: string };

function byKey(items: Record<string, unknown>[]): RecordMap {
  return new Map(items.map(item => [item.PK + "|" + item.SK, item]));
}

function matchesAction(row: Event, recipientId: string, content: RecordMap, follows: RecordMap) {
  if (row.kind === "FOLLOW") {
    const follow = follows.get(`USER#${row.actorUserId}|SUBSCRIPTION#${recipientId}`);
    return follow?.status === "ACTIVE" && follow.activityId === row.id;
  }
  const PK = "POST#" + row.postId;
  const post = content.get(PK + "|METADATA");
  if (post?.status !== "READY" || post.profileId !== recipientId || post.postId !== row.postId) {
    return false;
  }
  if (row.kind === "LIKE") {
    return content.get(PK + "|LIKE#" + row.actorUserId)?.activityId === row.id;
  }
  const comment = content.get(PK + "|COMMENT#" + row.id);
  return comment?.profileId === row.actorProfileId && comment.commentId === row.id;
}

// A bounded page of pointers is revalidated against current records. Project
// only the fields needed here, excluding captions, post media and comment text.
async function hydrate(recipientId: string, rows: Event[], notices: ModerationNotice[]) {
  const contentKeys: Key[] = [readKey(recipientId)];
  const followKeys: Key[] = [];
  for (const row of rows) {
    if (row.kind === "FOLLOW") {
      followKeys.push({ PK: "USER#" + row.actorUserId, SK: "SUBSCRIPTION#" + recipientId });
    } else {
      const PK = "POST#" + row.postId;
      contentKeys.push(
        { PK, SK: "METADATA" },
        { PK, SK: row.kind === "LIKE" ? "LIKE#" + row.actorUserId : "COMMENT#" + row.id }
      );
    }
  }
  const [content, follows, profiles] = await Promise.all([
    batchRead(posts, contentKeys, [
      "throughId", "postId", "profileId", "status", "activityId", "commentId"
    ]).then(byKey),
    followKeys.length ? batchRead(requireEnv("SUBSCRIPTIONS_TABLE_NAME"), followKeys, ["activityId", "status"])
      .then(byKey) : byKey([]),
    rows.length ? activeProfiles(requireEnv("PROFILES_TABLE_NAME"),
      rows.map(row => row.actorProfileId),
      ["userId", "username", "displayName", "image"]
    ).then(byKey) : byKey([])
  ]);
  const watermark = content.get("PROFILE#" + recipientId + "|ACTIVITY_READ")?.throughId;
  const visible = rows.filter(row => matchesAction(row, recipientId, content, follows));
  const signing = visible.length ? getMediaSigningConfig() : undefined;
  // Sign a repeated actor's small avatar once per page.
  const actors = new Map(await Promise.all([...new Set(visible.map(row => row.actorProfileId))].map(
    async id => {
      const profile = profiles.get("PROFILE#" + id + "|METADATA");
      if (!profile || profile.profileId !== id || !signing) return [id, undefined] as const;
      const { profileId, username, displayName, image } = await toProfileResponse(profile, signing, "small");
      return [id, {
        userId: profile.userId,
        actor: { profileId, username, displayName, ...(image?.url && { image: { url: image.url } }) }
      }] as const;
    }
  )));
  const isRead = (id: string) => typeof watermark === "string" && id <= watermark;
  const social = visible.flatMap(row => {
    const identity = actors.get(row.actorProfileId);
    if (!identity || identity.userId !== row.actorUserId) return [];
    return [{
      id: row.id,
      kind: row.kind,
      actor: identity.actor,
      createdAt: row.createdAt,
      ...(row.kind !== "FOLLOW" && { postId: row.postId }),
      read: isRead(row.id)
    }];
  });
  if (!notices.length) return social;
  // UUIDv7 order matches the descending sort keys of this single page.
  return [...social, ...notices.map(row => ({ ...row, read: isRead(row.id) }))]
    .sort((a, b) => a.id > b.id ? -1 : a.id < b.id ? 1 : 0);
}

export async function activityPage(recipientId: string, cursor?: string, includeNotices = false) {
  const PK = "PROFILE#" + recipientId;
  const page = await documentClient.send(new QueryCommand({
    TableName: posts,
    KeyConditionExpression: "PK = :recipient AND begins_with(SK, :prefix)",
    ExpressionAttributeValues: { ":recipient": PK, ":prefix": activityPrefix },
    ExclusiveStartKey: cursor ? inboxKey(recipientId, cursor) : undefined,
    ConsistentRead: true,
    Limit: 24,
    ScanIndexForward: false
  }));
  const now = Math.floor(Date.now() / 1000);
  const notices: ModerationNotice[] = [];
  const rows = (page.Items ?? []).flatMap(item => {
    if (item.kind === "MODERATION") {
      const notice = includeNotices && readNotice(item, recipientId, now);
      if (notice) notices.push(notice);
      return [];
    }
    const valid = entry.safeParse(item);
    if (!valid.success || item.PK !== PK || item.SK !== activityPrefix + valid.data.id ||
      valid.data.actorProfileId === recipientId || valid.data.expiresAt <= now) return [];
    return [valid.data];
  });
  return {
    events: rows.length || notices.length ? await hydrate(recipientId, rows, notices) : [],
    nextCursor: page.LastEvaluatedKey?.SK.slice(activityPrefix.length) as string | undefined
  };
}

// The target must exist in this recipient's own inbox. Concurrent or retried
// requests can advance the watermark but can never move it backwards.
export async function markActivityRead(recipientId: string, throughId: string) {
  const key = readKey(recipientId);
  try {
    await documentClient.send(new TransactWriteCommand({
      TransactItems: [
        { ConditionCheck: {
          TableName: posts,
          Key: inboxKey(recipientId, throughId),
          ConditionExpression: "#id = :id AND expiresAt > :now AND " +
            "(#kind <> :notice OR recipientProfileId = :recipient)",
          ExpressionAttributeNames: { "#id": "id", "#kind": "kind" },
          ExpressionAttributeValues: {
            ":id": throughId, ":now": Math.floor(Date.now() / 1000),
            ":notice": "MODERATION", ":recipient": recipientId
          }
        } },
        { Update: {
          TableName: posts,
          Key: key,
          UpdateExpression: "SET throughId = :id",
          ConditionExpression: "attribute_not_exists(throughId) OR throughId < :id",
          ExpressionAttributeValues: { ":id": throughId }
        } }
      ]
    }));
    return throughId;
  } catch (error) {
    if (!(error instanceof TransactionCanceledException)) throw error;
    const reasons = error.CancellationReasons;
    if (reasons?.[0]?.Code === "ConditionalCheckFailed") return;
    if (reasons?.[1]?.Code !== "ConditionalCheckFailed") throw error;
    const { Item } = await documentClient.send(new GetCommand({
      TableName: posts, Key: key, ConsistentRead: true
    }));
    if (typeof Item?.throughId === "string" && Item.throughId >= throughId) return Item.throughId;
    throw error;
  }
}
