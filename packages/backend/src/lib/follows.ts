import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "./dynamodb.js";
import { requireEnv } from "./env.js";

const prefix = "SUBSCRIPTION#";
export const profileIdPattern = /^[A-Za-z0-9_-]{1,100}$/;

/** Read one page of free follows. Other items here include paid entitlements. */
export async function followedCreators(userId: string, limit: number, afterProfile?: string) {
  const PK = `USER#${userId}`;
  const result = await documentClient.send(new QueryCommand({
    TableName: requireEnv("SUBSCRIPTIONS_TABLE_NAME"),
    ConsistentRead: true,
    KeyConditionExpression: "PK = :user AND begins_with(SK, :prefix)",
    ExpressionAttributeValues: { ":user": PK, ":prefix": prefix },
    ProjectionExpression: "SK, #status",
    ExpressionAttributeNames: { "#status": "status" },
    ExclusiveStartKey: afterProfile ? { PK, SK: prefix + afterProfile } : undefined,
    Limit: limit + 1
  }));
  const items = result.Items ?? [];
  const group = items.slice(0, limit);
  const idOf = (item: Record<string, unknown>) => String(item.SK).slice(prefix.length);
  const hasMore = items.length > limit || Boolean(result.LastEvaluatedKey);
  return {
    profileIds: group.filter(item => item.status === "ACTIVE").map(idOf),
    nextCursor: hasMore && group.length ? idOf(group[group.length - 1]) : undefined
  };
}
