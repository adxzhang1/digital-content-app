import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "./dynamodb.js";
import { requireEnv } from "./env.js";

// Keep this module lightweight. Read paths do not need Stripe credentials or SDK.
export function billingMode() {
  const mode = process.env.STRIPE_MODE;
  return mode === "test" || mode === "live" ? mode : null;
}

export const plan = { amountCents: 500, currency: "usd" } as const;

// The platform price can appear before sign-in without disclosing customer
// or Connect state or looking up a seller for every card. Only an authorized
// offer and Checkout can confirm whether the creator is accepting members.
export function membershipPlan(visibility: unknown) {
  if (visibility !== "MEMBERS") return;
  const mode = billingMode();
  return mode ? { ...plan, mode } : null;
}

export const membershipKey = (userId: string, profileId: string) => ({
  PK: `USER#${userId}`,
  SK: `MEMBERSHIP#${billingMode()}#${profileId}`
});

export const connectKey = (profileId: string) => ({
  PK: `PROFILE#${profileId}`,
  SK: `CONNECT#${billingMode()}`
});

export async function readBillingItem(Key: { PK: string; SK: string }) {
  const { Item } = await documentClient.send(new GetCommand({
    TableName: requireEnv("SUBSCRIPTIONS_TABLE_NAME"),
    Key,
    ConsistentRead: true
  }));
  return Item;
}

/** Only a reconciled, paid subscription from this deployment grants access. */
export function isMember(record: Record<string, unknown> | undefined): boolean {
  const mode = billingMode();
  const now = Date.now() / 1000;
  return mode !== null &&
    record?.mode === mode &&
    record.provider === "stripe" &&
    typeof record.subscriptionId === "string" &&
    record.subscriptionId.startsWith("sub_") &&
    record.status === "active" &&
    record.paymentVerified === true &&
    record.accessIssue === undefined &&
    // Older verified records only stored the end of the period.
    (record.currentPeriodStart === undefined ||
      (typeof record.currentPeriodStart === "number" &&
        Number.isSafeInteger(record.currentPeriodStart) &&
        record.currentPeriodStart > 0 && record.currentPeriodStart <= now)) &&
    typeof record.currentPeriodEnd === "number" &&
    Number.isSafeInteger(record.currentPeriodEnd) &&
    record.currentPeriodEnd > now;
}

export async function hasMembership(userId: string, profileId: string) {
  if (!billingMode()) return false;
  return isMember(await readBillingItem(membershipKey(userId, profileId)));
}

export async function canSellMembership(profileId: string) {
  if (!billingMode()) return false;
  const seller = await readBillingItem(connectKey(profileId));
  return seller?.ready === true && seller.readyUntil > Date.now();
}
