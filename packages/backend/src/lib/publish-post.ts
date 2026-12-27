import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "./dynamodb.js";
import { feedIndexKeys } from "./feed-index.js";

// Publish atomically. Neither index should contain partially processed media,
// and a duplicate completion event must never resurrect a deleted post.
export async function publishPost(
  table: string, post: Record<string, unknown>, media: unknown[]
) {
  const { postId, profileId, createdAt } = post;
  const feed = feedIndexKeys(post);
  await documentClient.send(new UpdateCommand({
    TableName: table,
    Key: { PK: `POST#${postId}`, SK: "METADATA" },
    UpdateExpression:
      "SET #media = :media, #status = :ready, updatedAt = :now, " +
      "version = if_not_exists(version, :zero) + :one, GSI1PK = :profilePk, GSI1SK = :postSk" +
      (feed ? ", GSI2PK = :feedPk, GSI2SK = :feedSk" : ""),
    ConditionExpression: "#status = :processing",
    ExpressionAttributeNames: { "#media": "media", "#status": "status" },
    ExpressionAttributeValues: {
      ":media": media,
      ":processing": "PROCESSING",
      ":ready": "READY",
      ":now": new Date().toISOString(),
      ":zero": 0,
      ":one": 1,
      ":profilePk": `PROFILE#${profileId}`,
      ":postSk": `POST#${createdAt}#${postId}`,
      ...(feed && { ":feedPk": feed.GSI2PK, ":feedSk": feed.GSI2SK })
    }
  }));
}
