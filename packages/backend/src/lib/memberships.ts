import { randomUUID } from "node:crypto";
import { PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "./dynamodb.js";
import {
  billingMode, isMember, membershipKey, previousPeriodAt, readBillingItem, type PreviousPeriod
} from "./entitlements.js";
import { requireEnv } from "./env.js";
import type { Billing } from "./stripe-config.js";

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
  checkoutTerms: Pick<Billing, "origin" | "platformFeePercent" | "automaticTax">;
  revision: string;
  status: string;
  sessionId?: string;
  subscriptionId?: string;
  currentPeriodStart?: number;
  currentPeriodEnd?: number;
  cancelAtPeriodEnd?: boolean;
  paymentVerified?: boolean;
  collectionPaused?: true;
  chargeId?: string;
  previousPeriod?: PreviousPeriod;
  accessIssue?: "refunded" | "disputed" | "paused";
  issueChargeId?: string;
  recentEvents?: string[];
};

export function membershipSummary(item: Membership) {
  const previous = previousPeriodAt(item, Date.now() / 1000);
  const prepaid = previous?.currentPeriodEnd === item.currentPeriodStart &&
    item.paymentVerified && !item.accessIssue;
  return {
    profileId: item.profileId,
    username: item.username,
    displayName: item.displayName,
    status: item.status,
    active: isMember(item),
    accessIssue: item.collectionPaused ? "paused" : previous ? previous.accessIssue : item.accessIssue,
    currentPeriodEnd: previous && !prepaid ? previous.currentPeriodEnd : item.currentPeriodEnd ?? null,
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

export async function listMemberships(
  userId: string, { cursor, include }: { cursor?: string; include?: string }
) {
  const key = membershipKey(userId, "");
  // Bound reads even if there are many abandoned checkout reservations.
  // A returning buyer can check the purchase without walking their history.
  const [page, pinned] = await Promise.all([
    documentClient.send(new QueryCommand({
      TableName: requireEnv("SUBSCRIPTIONS_TABLE_NAME"),
      ConsistentRead: true,
      KeyConditionExpression: "PK = :viewer AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: { ":viewer": key.PK, ":prefix": key.SK },
      ExclusiveStartKey: cursor ? membershipKey(userId, cursor) : undefined,
      Limit: 60
    })),
    include && !cursor ? getMembership(userId, include) : undefined
  ]);
  const memberships = (page.Items ?? [])
    .filter(item => item.mode === billingMode() && item.subscriptionId && item.profileId !== include)
    .map(item => membershipSummary(item as Membership));
  memberships.sort((a, b) => Number(b.active) - Number(a.active) ||
    a.displayName.localeCompare(b.displayName));
  if (pinned?.subscriptionId && pinned.mode === billingMode()) {
    memberships.unshift(membershipSummary(pinned));
  }
  return {
    memberships,
    nextCursor: page.LastEvaluatedKey?.SK.slice(key.SK.length) as string | undefined
  };
}
