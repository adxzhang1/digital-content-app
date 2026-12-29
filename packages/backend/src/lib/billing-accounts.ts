import { PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "./dynamodb.js";
import { billingMode, connectKey, plan, readBillingItem } from "./entitlements.js";
import { requireEnv } from "./env.js";
import type { Billing } from "./stripe-config.js";

const table = () => requireEnv("SUBSCRIPTIONS_TABLE_NAME");
const customerKey = (userId: string) => ({
  PK: `USER#${userId}`, SK: `CUSTOMER#${billingMode()}`
});

export async function getCustomer(userId: string): Promise<string | undefined> {
  return (await readBillingItem(customerKey(userId)))?.customerId;
}

export async function ensureCustomer({ stripe }: Billing, userId: string): Promise<string> {
  const current = await getCustomer(userId);
  if (current) return current;
  // The principal is the internal immutable id. Checkout collects the email.
  const customer = await stripe.customers.create(
    { metadata: { userId } },
    { idempotencyKey: `customer:${userId}` }
  );
  await documentClient.send(new PutCommand({
    TableName: table(),
    Item: { ...customerKey(userId), customerId: customer.id },
    ConditionExpression: "attribute_not_exists(PK) OR customerId = :customer",
    ExpressionAttributeValues: { ":customer": customer.id }
  }));
  return customer.id;
}

type Seller = {
  accountId: string;
  ready: boolean;
  readyUntil: number;
  priceId?: string;
};

/** Never accept account IDs or return URLs from the browser. */
export async function getSeller(
  { stripe }: Billing,
  profileId: string,
  refresh: "always" | "pending" | "stale" = "stale"
): Promise<Seller | undefined> {
  const key = connectKey(profileId);
  const seller = await readBillingItem(key) as Seller | undefined;
  // Leave room for the creator to finish composing and upload their media.
  const threshold = Date.now() + (refresh === "pending" ? 30 * 60_000 : 0);
  if (!seller || (refresh !== "always" && (refresh === "stale" || seller.ready) &&
      seller.readyUntil > threshold)) {
    return seller;
  }
  const account = await stripe.accounts.retrieve(seller.accountId);
  const ready = account.payouts_enabled && account.charges_enabled &&
    account.details_submitted && account.capabilities?.transfers === "active";
  const readyUntil = Date.now() + 60 * 60 * 1000;
  await documentClient.send(new UpdateCommand({
    TableName: table(),
    Key: key,
    UpdateExpression: "SET ready = :ready, readyUntil = :until",
    ConditionExpression: "accountId = :account",
    ExpressionAttributeValues: {
      ":account": seller.accountId, ":ready": ready, ":until": readyUntil
    }
  }));
  return { ...seller, ready, readyUntil };
}

export async function connectCreator(billing: Billing, profileId: string) {
  const { stripe, origin } = billing;
  const seller = await getSeller(billing, profileId, "always");
  if (seller?.ready) return stripe.accounts.createLoginLink(seller.accountId);
  let accountId = seller?.accountId;
  if (!accountId) {
    const account = await stripe.accounts.create({
      type: "express",
      capabilities: { transfers: { requested: true }, card_payments: { requested: true } },
      metadata: { profileId }
    }, { idempotencyKey: `connect:${profileId}` });
    accountId = account.id;
    await documentClient.send(new UpdateCommand({
      TableName: table(),
      Key: connectKey(profileId),
      UpdateExpression: "SET accountId = :account",
      ConditionExpression: "attribute_not_exists(PK) OR accountId = :account",
      ExpressionAttributeValues: { ":account": accountId }
    }));
  }
  return stripe.accountLinks.create({
    type: "account_onboarding",
    account: accountId,
    return_url: `${origin}/me/?connect=return`,
    refresh_url: `${origin}/me/?connect=refresh`
  });
}

/** One catalog entry per creator so the portal identifies each subscription. */
export async function ensurePrice(
  { stripe }: Billing, seller: Seller, profileId: string, username: string
): Promise<string> {
  if (seller.priceId) return seller.priceId;
  const price = await stripe.prices.create({
    product_data: { name: `@${username} membership`, metadata: { profileId } },
    unit_amount: plan.amountCents,
    currency: plan.currency,
    recurring: { interval: "month" }
  }, { idempotencyKey: `monthly:${profileId}:${plan.amountCents}` });
  await documentClient.send(new UpdateCommand({
    TableName: table(),
    Key: connectKey(profileId),
    UpdateExpression: "SET priceId = :price",
    ConditionExpression: "accountId = :account AND (attribute_not_exists(priceId) OR priceId = :price)",
    ExpressionAttributeValues: { ":account": seller.accountId, ":price": price.id }
  }));
  return price.id;
}
