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

// A renewal can be confirmed before the current, independently paid period
// expires. Keep one earlier period tied to its own captured charge.
export type PreviousPeriod = {
  subscriptionId: string;
  chargeId: string;
  currentPeriodStart: number;
  currentPeriodEnd: number;
  paymentVerified: boolean;
  accessIssue?: "refunded" | "disputed";
};

export function previousPeriodAt(record: Record<string, unknown>, now: number) {
  const previous = record.previousPeriod as PreviousPeriod | undefined;
  if (record.status !== "active" || record.collectionPaused || record.accessIssue === "paused" ||
      !previous || previous.subscriptionId !== record.subscriptionId ||
      typeof previous.chargeId !== "string" || !previous.chargeId.startsWith("ch_") ||
      typeof record.currentPeriodStart !== "number" || !Number.isSafeInteger(record.currentPeriodStart) ||
      typeof record.currentPeriodEnd !== "number" || !Number.isSafeInteger(record.currentPeriodEnd) ||
      !Number.isSafeInteger(previous.currentPeriodStart) || previous.currentPeriodStart <= 0 ||
      !Number.isSafeInteger(previous.currentPeriodEnd) ||
      previous.currentPeriodStart > now || previous.currentPeriodEnd <= now ||
      previous.currentPeriodEnd > record.currentPeriodStart) return;
  // A scheduled cancellation may fall inside this period and can be
  // rescinded before it takes effect. Keep its original paid boundary.
  const end = Math.min(previous.currentPeriodEnd, record.currentPeriodEnd);
  if (end > now) return { ...previous, currentPeriodEnd: end };
}

/** Only a reconciled, paid subscription from this deployment grants access. */
export function isMember(record: Record<string, unknown> | undefined): boolean {
  const mode = billingMode();
  const now = Date.now() / 1000;
  if (!mode || record?.mode !== mode || record.provider !== "stripe" ||
      typeof record.subscriptionId !== "string" || !record.subscriptionId.startsWith("sub_") ||
      record.status !== "active" || record.collectionPaused || record.accessIssue === "paused") return false;
  const period = previousPeriodAt(record, now) ?? record;
  return period.paymentVerified === true && period.accessIssue === undefined &&
    // Older verified records only stored the end of the period.
    (period.currentPeriodStart === undefined ||
      (typeof period.currentPeriodStart === "number" &&
        Number.isSafeInteger(period.currentPeriodStart) &&
        period.currentPeriodStart > 0 && period.currentPeriodStart <= now)) &&
    typeof period.currentPeriodEnd === "number" &&
    Number.isSafeInteger(period.currentPeriodEnd) &&
    period.currentPeriodEnd > now;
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
