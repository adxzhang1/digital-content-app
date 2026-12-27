import { randomUUID } from "node:crypto";
import { PutCommand, QueryCommand, type QueryCommandOutput } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "./dynamodb.js";
import { billingMode, isMember, membershipKey, readBillingItem } from "./entitlements.js";
import { requireEnv } from "./env.js";

export type Membership = {
  provider: "stripe";
  mode: "test" | "live";
  userId: string;
  profileId: string;
  username: string;
  displayName: string;
  customerId: string;
  accountId: string;
  priceId: string;
  attemptId: string;
  revision: string;
  status: string;
  sessionId?: string;
  subscriptionId?: string;
  currentPeriodEnd?: number;
  cancelAtPeriodEnd?: boolean;
  paymentVerified?: boolean;
  lastEventId?: string;
};

export function membershipSummary(item: Membership) {
  return {
    profileId: item.profileId,
    username: item.username,
    displayName: item.displayName,
    status: item.status,
    active: isMember(item),
    currentPeriodEnd: item.currentPeriodEnd ?? null,
    cancelAtPeriodEnd: item.cancelAtPeriodEnd ?? false
  };
}

export async function getMembership(userId: string, profileId: string) {
  const record = await readBillingItem(membershipKey(userId, profileId));
  return record as Membership | undefined;
}

/** Preserve the compare-and-set boundary across every Stripe network call. */
export async function saveMembership(
  next: Omit<Membership, "revision">,
  previous?: Membership
): Promise<Membership> {
  const item = { ...next, revision: randomUUID() };
  await documentClient.send(new PutCommand({
    TableName: requireEnv("SUBSCRIPTIONS_TABLE_NAME"),
    Item: { ...membershipKey(next.userId, next.profileId), ...item },
    ConditionExpression: previous ? "#rev = :previous" : "attribute_not_exists(PK)",
    ExpressionAttributeNames: previous ? { "#rev": "revision" } : undefined,
    ExpressionAttributeValues: previous ? { ":previous": previous.revision } : undefined
  }));
  return item;
}

export async function listMemberships(userId: string) {
  const memberships = [];
  let cursor: QueryCommandOutput["LastEvaluatedKey"];
  const key = membershipKey(userId, "");
  do {
    const page: QueryCommandOutput = await documentClient.send(new QueryCommand({
      TableName: requireEnv("SUBSCRIPTIONS_TABLE_NAME"),
      ConsistentRead: true,
      KeyConditionExpression: "PK = :viewer AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: { ":viewer": key.PK, ":prefix": key.SK },
      ExclusiveStartKey: cursor
    }));
    for (const item of page.Items ?? []) {
      if (item.mode === billingMode() && item.subscriptionId) {
        memberships.push(membershipSummary(item as Membership));
      }
    }
    cursor = page.LastEvaluatedKey;
  } while (cursor);
  return memberships.sort((a, b) => Number(b.active) - Number(a.active) ||
    a.displayName.localeCompare(b.displayName));
}
