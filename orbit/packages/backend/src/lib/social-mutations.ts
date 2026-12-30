import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { v7 as uuidv7 } from "uuid";
import { activeActorCheck, newActivity, removeActivity } from "./activity.js";
import type { OnboardedUser } from "./auth.js";
import { documentClient } from "./dynamodb.js";
import { requireEnv } from "./env.js";
import { json } from "./http.js";
import { canViewPost } from "./post-access.js";
import { activeProfileCondition } from "./profile-state.js";
import { getProfileById } from "./profiles.js";
import { publicPreviewOf } from "./public-preview.js";
import { reportKey } from "./reports.js";

const TableName = requireEnv("POSTS_TABLE_NAME");

type CommentChange =
  | { add: true; body: string; requestId?: string }
  | { add: false; commentId: string };

async function repeatedComment(
  key: { PK: string; SK: string }, postId: string, body: string
) {
  const { Item } = await documentClient.send(new GetCommand({
    TableName, Key: key, ConsistentRead: true
  }));
  if (Item?.postId === postId) {
    const { Item: original } = await documentClient.send(new GetCommand({
      TableName, Key: { PK: "POST#" + postId, SK: "COMMENT#" + Item.commentId },
      ConsistentRead: true
    }));
    if (original?.body === body) return json(200, { commentId: Item.commentId });
  }
  return json(409, { message: "This comment request has already been used." });
}

export async function changeComment(
  viewer: OnboardedUser,
  post: Record<string, unknown>,
  change: CommentChange
) {
  const PK = "POST#" + post.postId;
  const commentId = change.add ? uuidv7() : change.commentId;
  const key = { PK, SK: "COMMENT#" + commentId };
  const owner = post.profileId === viewer.profileId;
  const now = Date.now();
  const postId = String(post.postId);
  const recipientId = String(post.profileId);
  const activity = change.add
    ? newActivity(viewer, recipientId, { kind: "COMMENT", postId, commentId }).writes
    : removeActivity(recipientId, commentId);
  const request = change.add && change.requestId
    ? { PK: "USER#" + viewer.userId, SK: "COMMENT_REQUEST#" + change.requestId }
    : undefined;

  try {
    await documentClient.send(new TransactWriteCommand({
      TransactItems: [
        {
          Update: {
            TableName,
            Key: { PK, SK: "METADATA" },
            UpdateExpression: "ADD commentCount :delta",
            ConditionExpression: "profileId = :profile AND #status = :ready" +
              (change.add ? "" : " AND commentCount >= :one"),
            ExpressionAttributeNames: { "#status": "status" },
            ExpressionAttributeValues: {
              ":profile": post.profileId,
              ":ready": "READY",
              ":delta": change.add ? 1 : -1,
              ...(!change.add && { ":one": 1 })
            }
          }
        },
        change.add ? {
          Put: {
            TableName,
            Item: {
              ...key,
              commentId,
              profileId: viewer.profileId,
              body: change.body,
              createdAt: new Date(now).toISOString()
            },
            ConditionExpression: "attribute_not_exists(PK)"
          }
        } : {
          Delete: {
            TableName,
            Key: key,
            ConditionExpression: owner ? "attribute_exists(PK)" : "profileId = :author",
            ExpressionAttributeValues: owner ? undefined : { ":author": viewer.profileId }
          }
        },
        // One marker per account keeps the rate check atomic and storage bounded.
        ...(change.add ? [{
          Put: {
            TableName,
            Item: { PK: "USER#" + viewer.userId, SK: "LAST_COMMENT", createdMs: now },
            ConditionExpression: "attribute_not_exists(PK) OR createdMs <= :cutoff",
            ExpressionAttributeValues: { ":cutoff": now - 2000 }
          }
        }] : []),
        // Only the ID is retained for retries. The comment text is stored once.
        ...(request ? [{
          Put: {
            TableName,
            Item: { ...request, postId, commentId, expiresAt: Math.floor(now / 1000) + 86400 },
            ConditionExpression: "attribute_not_exists(PK)"
          }
        }] : []),
        ...activity,
        ...(change.add ? [activeActorCheck(viewer)] : [])
      ]
    }));
  } catch (error) {
    if (!(error instanceof TransactionCanceledException)) throw error;
    if (change.add &&
        error.CancellationReasons?.[3 + Number(!!request) + activity.length]?.Code === "ConditionalCheckFailed") {
      return json(403, { code: "PROFILE_INACTIVE", message: "An active profile is required to comment." });
    }
    if (change.add && request && error.CancellationReasons?.[3]?.Code === "ConditionalCheckFailed") {
      return repeatedComment(request, postId, change.body);
    }
    if (error.CancellationReasons?.[2]?.Code === "ConditionalCheckFailed") {
      return json(429, { message: "Wait a couple seconds before commenting again." });
    }
    if (error.CancellationReasons?.some(reason => reason.Code === "ConditionalCheckFailed")) {
      return json(404, { message: "Post or comment unavailable." });
    }
    throw error;
  }
  return json(change.add ? 201 : 200, { commentId });
}

type PostTarget = "post" | "preview";
type ReportTarget = { target: PostTarget; commentId?: never } | { target: "comment"; commentId: string };

// A post and its preview share a key. Preserve the first target and reason
// from this reporter, without copying the text or media into the queue.
function openReport(
  viewer: OnboardedUser, post: Record<string, unknown>, reason: string,
  { target, commentId }: ReportTarget
) {
  return {
    TableName,
    Item: {
      ...reportKey(String(post.postId), viewer.userId, commentId),
      postId: post.postId,
      profileId: post.profileId,
      target,
      ...(commentId && { commentId }),
      reporterId: viewer.userId,
      reason,
      createdAt: new Date().toISOString()
    },
    ConditionExpression: "attribute_not_exists(PK)"
  };
}

// Both report types have two independent target checks followed by the
// deduplicating put. Never acknowledge a duplicate over a stale target.
async function submitReport(command: TransactWriteCommand, missing: ReturnType<typeof json>) {
  try {
    await documentClient.send(command);
  } catch (error) {
    if (!(error instanceof TransactionCanceledException)) throw error;
    const reasons = error.CancellationReasons;
    if (reasons?.slice(0, 2).some(r => r.Code === "ConditionalCheckFailed")) return missing;
    if (reasons?.[2]?.Code !== "ConditionalCheckFailed") throw error;
  }
  return json(202, { received: true });
}

export async function reportPost(
  viewer: OnboardedUser,
  post: Record<string, unknown>,
  reason: string,
  requestedTarget?: PostTarget
) {
  const missing = json(404, { message: "Post unavailable." });
  if (viewer.profileId === post.profileId) return missing;
  const preview = publicPreviewOf(post);
  // Older clients omit the target. If a preview is visible, choose the
  // narrower scope even when the reporter can also see the full post.
  const target = requestedTarget ?? (preview ? "preview" : "post");
  const allowed = target === "preview" ? Boolean(preview) : await canViewPost(viewer, post);
  if (!allowed) return missing;
  // If the audience or public line changes before commit, require a fresh review.
  return submitReport(new TransactWriteCommand({
    TransactItems: [
      { ConditionCheck: {
        TableName, Key: { PK: "POST#" + post.postId, SK: "METADATA" },
        ConditionExpression: "profileId = :owner AND #status = :ready" +
          (post.visibility === undefined ? " AND attribute_not_exists(#visibility)" : " AND #visibility = :audience") +
          (preview ? " AND publicPreview = :preview" : ""),
        ExpressionAttributeNames: { "#status": "status", "#visibility": "visibility" },
        ExpressionAttributeValues: {
          ":owner": post.profileId, ":ready": "READY",
          ...(post.visibility !== undefined && { ":audience": post.visibility }),
          ...(preview && { ":preview": post.publicPreview })
        }
      } },
      { ConditionCheck: {
        TableName: requireEnv("PROFILES_TABLE_NAME"),
        Key: { PK: "PROFILE#" + post.profileId, SK: "METADATA" },
        ...activeProfileCondition(String(post.profileId))
      } },
      { Put: openReport(viewer, post, reason, { target }) }
    ]
  }), missing);
}

export async function reportComment(
  viewer: OnboardedUser,
  post: Record<string, unknown>,
  commentId: string,
  reason: string
) {
  const PK = "POST#" + post.postId;
  const Key = { PK, SK: "COMMENT#" + commentId };
  const { Item } = await documentClient.send(new GetCommand({
    TableName, Key, ConsistentRead: true, ProjectionExpression: "commentId, profileId"
  }));
  const missing = json(404, { message: "Post or comment unavailable." });
  if (Item?.commentId !== commentId || typeof Item.profileId !== "string" ||
      Item.profileId === viewer.profileId ||
      !await getProfileById(requireEnv("PROFILES_TABLE_NAME"), Item.profileId)) return missing;
  return submitReport(new TransactWriteCommand({
    TransactItems: [
      { ConditionCheck: {
        TableName, Key: { PK, SK: "METADATA" },
        ConditionExpression: "profileId = :owner AND #status = :ready",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: { ":owner": post.profileId, ":ready": "READY" }
      } },
      { ConditionCheck: {
        TableName, Key,
        ConditionExpression: "commentId = :id AND profileId = :author",
        ExpressionAttributeValues: { ":id": commentId, ":author": Item.profileId }
      } },
      { Put: openReport(viewer, post, reason, { target: "comment", commentId }) }
    ]
  }), missing);
}
