import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { TransactWriteCommand, UpdateCommand, type UpdateCommandInput } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "./dynamodb.js";
import { requireEnv } from "./env.js";
import { feedIndexKeys } from "./feed-index.js";
import { activeOwnerCondition, activeProfileCondition } from "./profile-state.js";

type PostTransition = Pick<UpdateCommandInput, "UpdateExpression" |
  "ExpressionAttributeNames" | "ExpressionAttributeValues"> & { claimVideo?: boolean };

// Jobs may run long after the request. Check the exact processing row and
// current creator together when claiming a paid job or publishing its result.
export async function transitionPost(
  table: string, post: Record<string, unknown>, change: PostTransition
): Promise<boolean> {
  const { profileId, postId, userId } = post;
  if (typeof profileId !== "string" || typeof postId !== "string") throw new Error("Invalid processing row.");
  if (userId !== undefined && (typeof userId !== "string" || !userId)) throw new Error("Invalid upload owner.");
  const Key = { PK: "POST#" + postId, SK: "METADATA" };
  const condition = "profileId = :ownerProfile AND postId = :post AND #status = :processing" +
    (userId ? " AND userId = :user" : " AND attribute_not_exists(userId)") +
    (change.claimVideo ? " AND attribute_not_exists(dispatchId) AND attribute_not_exists(mediaConvertJobId)" : "");
  const values = {
    ":ownerProfile": profileId, ":post": postId, ":processing": "PROCESSING",
    ...(userId && { ":user": userId })
  };
  try {
    await documentClient.send(new TransactWriteCommand({
      TransactItems: [
        { Update: {
          TableName: table, Key, UpdateExpression: change.UpdateExpression,
          ConditionExpression: condition,
          ExpressionAttributeNames: { ...change.ExpressionAttributeNames, "#status": "status" },
          ExpressionAttributeValues: { ...change.ExpressionAttributeValues, ...values }
        } },
        { ConditionCheck: {
          TableName: requireEnv("PROFILES_TABLE_NAME"),
          Key: { PK: "PROFILE#" + profileId, SK: "METADATA" },
          ...(userId ? activeOwnerCondition({ profileId, userId }) : activeProfileCondition(profileId))
        } }
      ]
    }));
    return true;
  } catch (error) {
    if (!(error instanceof TransactionCanceledException)) throw error;
    // A different worker or moderation decision already won.
    if (error.CancellationReasons?.[0]?.Code === "ConditionalCheckFailed") return false;
    if (error.CancellationReasons?.[1]?.Code !== "ConditionalCheckFailed") throw error;
  }

  // A removed creator should not leave the composer polling PROCESSING.
  // Retain the original transition guard so a concurrent claim stays intact.
  try {
    await documentClient.send(new UpdateCommand({
      TableName: table, Key,
      ConditionExpression: condition,
      UpdateExpression: "SET #status = :failed, failedAt = :now, updatedAt = :now, " +
        "failureReason = :reason, version = if_not_exists(version, :zero) + :one",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: {
        ...values, ":failed": "FAILED", ":reason": "Creator unavailable.",
        ":now": new Date().toISOString(), ":zero": 0, ":one": 1
      }
    }));
  } catch (error) {
    if (!(error instanceof Error && error.name === "ConditionalCheckFailedException")) throw error;
  }
  return false;
}

// Neither index should contain partially processed media, and a duplicate
// completion event must never resurrect a deleted post.
export async function publishPost(
  table: string, post: Record<string, unknown>, media: unknown[]
) {
  const { postId, profileId, createdAt } = post;
  const feed = feedIndexKeys(post);
  return transitionPost(table, post, {
    UpdateExpression:
      "SET #media = :media, #status = :ready, updatedAt = :now, " +
      "version = if_not_exists(version, :zero) + :one, GSI1PK = :profilePk, GSI1SK = :postSk" +
      (feed ? ", GSI2PK = :feedPk, GSI2SK = :feedSk" : ""),
    ExpressionAttributeNames: { "#media": "media" },
    ExpressionAttributeValues: {
      ":media": media,
      ":ready": "READY",
      ":now": new Date().toISOString(),
      ":zero": 0,
      ":one": 1,
      ":profilePk": `PROFILE#${profileId}`,
      ":postSk": `POST#${createdAt}#${postId}`,
      ...(feed && { ":feedPk": feed.GSI2PK, ":feedSk": feed.GSI2SK })
    }
  });
}
