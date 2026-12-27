import { ConditionalCheckFailedException, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { PutCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { v7 as uuidv7 } from "uuid";
import type { OnboardedUser } from "./auth.js";
import { documentClient } from "./dynamodb.js";
import { requireEnv } from "./env.js";
import { json } from "./http.js";

const TableName = requireEnv("POSTS_TABLE_NAME");

type CommentChange = { add: true; body: string } | { add: false; commentId: string };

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
        }] : [])
      ]
    }));
  } catch (error) {
    if (!(error instanceof TransactionCanceledException)) throw error;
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

// A persistent, queryable inbox. Repeat reports don't overwrite the first
// reason or disclose if the reporter already flagged a post.
export async function reportPost(
  viewer: OnboardedUser,
  post: Record<string, unknown>,
  reason: string
) {
  try {
    await documentClient.send(new PutCommand({
      TableName,
      Item: {
        PK: "MODERATION#OPEN",
        SK: "POST#" + post.postId + "#USER#" + viewer.userId,
        postId: post.postId,
        profileId: post.profileId,
        reporterId: viewer.userId,
        reason,
        createdAt: new Date().toISOString()
      },
      ConditionExpression: "attribute_not_exists(PK)"
    }));
  } catch (error) {
    if (!(error instanceof ConditionalCheckFailedException)) throw error;
  }
  return json(202, { received: true });
}
