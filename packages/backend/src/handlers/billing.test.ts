import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { SSMClient } from "@aws-sdk/client-ssm";
import { documentClient } from "../lib/dynamodb.js";
import {
  canSellMembership, hasMembership, isMember, membershipKey
} from "../lib/entitlements.js";
import { loadBilling } from "../lib/stripe-config.js";
import { handler as billing } from "./billing.js";
import { handler as webhook } from "./stripe-webhook.js";

const viewer = { firebaseUid: "firebase", userId: "viewer", profileId: "reader", emailVerified: true };
const creator = { firebaseUid: "other", userId: "artist", profileId: "creator", emailVerified: true };
const origin = "https://app.example.org";
const periodEnd = Math.floor(Date.now() / 1000) + 86400;

function request(routeKey: string, payload = {}, user = viewer) {
  return {
    routeKey,
    headers: {},
    body: JSON.stringify(payload),
    requestContext: { authorizer: { lambda: user } },
    pathParameters: { profileId: "creator" }
  } as unknown as APIGatewayProxyEventV2;
}

async function setup(t: TestContext) {
  Object.assign(process.env, {
    STRIPE_MODE: "test",
    STRIPE_CONFIG_PARAMETER_NAME: "test-param",
    SUBSCRIPTIONS_TABLE_NAME: "subscriptions",
    PROFILES_TABLE_NAME: "profiles"
  });
  t.mock.method(SSMClient.prototype, "send", async () => ({
    Parameter: {
      Value: JSON.stringify({
        secretKey: "sk_test_never_sent",
        webhookSecret: "whsec_unit_test_secret",
        origin,
        platformFeePercent: 10,
        automaticTax: false
      })
    }
  }));
  const records = new Map<string, Record<string, unknown>>();
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      if (command.input.TableName === "profiles") {
        return { Item: { ...creator, username: "artist", displayName: "Artist" } };
      }
      assert.equal(command.input.ConsistentRead, true);
      return { Item: records.get(command.input.Key!.SK) };
    }
    if (command instanceof PutCommand) {
      const item = command.input.Item!;
      if (item.SK.startsWith("MEMBERSHIP#")) {
        const previous = records.get(item.SK);
        assert.equal(command.input.ExpressionAttributeValues?.[":previous"], previous?.revision);
        assert.match(command.input.ConditionExpression!, previous ? /#rev/ : /attribute_not_exists/);
      }
      records.set(item.SK, item);
      return {};
    }
    if (command instanceof QueryCommand) {
      const prefix = command.input.ExpressionAttributeValues![":prefix"];
      assert.equal(prefix, "MEMBERSHIP#test#");
      assert.equal(command.input.Limit, 60);
      const after = command.input.ExclusiveStartKey?.SK ?? "";
      const rows = Array.from(records.values())
        .filter(item => String(item.SK).startsWith(prefix) && String(item.SK) > after);
      const Items = rows.slice(0, command.input.Limit);
      return {
        Items,
        LastEvaluatedKey: rows.length > Items.length ? { SK: Items.at(-1)!.SK } : undefined
      };
    }
    assert.ok(command instanceof UpdateCommand);
    const { Key, ExpressionAttributeValues: values } = command.input;
    const row = { ...records.get(Key!.SK), accountId: values![":account"] };
    if (":ready" in values!) {
      Object.assign(row, { ready: values![":ready"], readyUntil: values![":until"] });
    }
    if (":price" in values!) Object.assign(row, { priceId: values![":price"] });
    records.set(Key!.SK, row);
    return {};
  });
  const config = await loadBilling();
  assert.ok(config);
  const { stripe } = config;
  t.mock.method(stripe.accounts, "retrieve", async (id: string) => ({
    id, payouts_enabled: true, charges_enabled: true, details_submitted: true,
    capabilities: { transfers: "active" }
  }));
  return { records, stripe, secret: config.webhookSecret };
}

test("disabled endpoints require login and cannot contact Stripe or grant access", async () => {
  delete process.env.STRIPE_MODE;
  const event = request("GET /me/memberships");
  assert.equal((await billing({ ...event, requestContext: {} } as APIGatewayProxyEventV2)).statusCode, 401);
  const result = JSON.parse((await billing(event)).body!);
  assert.equal(result.enabled, false);
  assert.equal(result.creatorStatus, "disabled");
  assert.equal((await billing(request("POST /billing/connect"))).statusCode, 503);
  assert.equal(await hasMembership("viewer", "creator"), false);
  assert.equal(await canSellMembership("creator"), false);
  assert.equal((await webhook(request("POST /billing/webhook"))).statusCode, 400);
});

test("only verified payments within the current paid period and mode unlock posts", () => {
  process.env.STRIPE_MODE = "test";
  const valid = {
    subscriptionId: "sub_1", status: "active", currentPeriodEnd: periodEnd,
    provider: "stripe", mode: "test", paymentVerified: true
  };
  assert.equal(isMember(valid), true);
  assert.equal(isMember({ ...valid, cancelAtPeriodEnd: true }), true);
  for (const change of [
    { paymentVerified: false }, { currentPeriodEnd: 1 }, { currentPeriodEnd: Infinity },
    { status: "ACTIVE" }, { status: "past_due" }, { status: "trialing" },
    { provider: "demo" }, { subscriptionId: "" }, { mode: "live" }
  ]) assert.equal(isMember({ ...valid, ...change }), false);
  process.env.STRIPE_MODE = "live";
  assert.equal(isMember(valid), false);
});

test("Connect binds account links and readiness to the signed-in creator", async t => {
  const { stripe } = await setup(t);
  const create = t.mock.method(stripe.accounts, "create", async () => ({ id: "acct_1" }));
  const links = t.mock.method(stripe.accountLinks, "create", async () => ({ url: "https://connect.stripe.com/" }));
  const logins = t.mock.method(stripe.accounts, "createLoginLink", async () => ({ url: "https://dashboard.stripe.com/" }));
  const unverified = { ...creator, emailVerified: false };
  const denied = await billing(request("POST /billing/connect", { emailVerified: true }, unverified));
  assert.equal(denied.statusCode, 403);
  assert.equal(JSON.parse(denied.body!).code, "EMAIL_VERIFICATION_REQUIRED");
  assert.equal(create.mock.callCount(), 0);
  assert.equal((await billing(request("GET /me/memberships", {}, unverified))).statusCode, 200);
  const connect = request("POST /billing/connect", { profileId: "someone", return_url: "https://evil.test" }, creator);
  assert.equal((await billing(connect)).statusCode, 200);
  assert.deepEqual(create.mock.calls[0].arguments[0]?.metadata, { profileId: "creator" });
  assert.equal(links.mock.calls[0].arguments[0]?.return_url, origin + "/me/?connect=return");
  assert.equal(await canSellMembership("creator"), false);
  const status = await billing(request("GET /me/memberships", {}, creator));
  assert.equal(JSON.parse(status.body!).creatorStatus, "ready");
  assert.equal(await canSellMembership("creator"), true);
  assert.equal((await billing(connect)).statusCode, 200);
  assert.equal(logins.mock.calls[0].arguments[0], "acct_1");
});

test("membership history bounds abandoned attempts and pins the returning purchase only once", async t => {
  const { records } = await setup(t);
  for (let i = 0; i < 62; i++) {
    const profileId = `creator${String(i).padStart(2, "0")}`;
    const key = membershipKey(viewer.userId, profileId);
    records.set(key.SK, {
      ...key, profileId, mode: "test", displayName: "Artist",
      subscriptionId: i < 60 ? undefined : "sub_" + i,
      status: i < 60 ? "pending" : "canceled"
    });
  }
  const list = (cursor?: string) => billing({
    ...request("GET /me/memberships"),
    queryStringParameters: { include: "creator61", cursor }
  });
  assert.equal((await list("USER#other")).statusCode, 400);
  const first = JSON.parse((await list()).body!);
  assert.equal(first.platformFeePercent, 10);
  assert.equal(first.nextCursor, "creator59");
  assert.equal(first.memberships.length, 1);
  assert.equal(first.memberships[0].profileId, "creator61");
  const second = JSON.parse((await list(first.nextCursor)).body!);
  assert.equal(second.nextCursor, undefined);
  assert.equal(second.memberships.length, 1);
  assert.equal(second.memberships[0].profileId, "creator60");
});

test("Checkout reserves one server-priced attempt and reuses an open session", async t => {
  const { stripe, records } = await setup(t);
  records.set("CONNECT#test", { accountId: "acct_1" });
  const checkout = request("POST /billing/checkout", { profileId: "creator" });
  assert.equal((await billing(request("POST /billing/checkout", { profileId: "reader" }))).statusCode, 400);
  assert.equal((await billing(request("POST /billing/checkout", { profileId: "creator", amount: 1 }))).statusCode, 400);
  t.mock.method(stripe.customers, "create", async () => ({ id: "cus_1" }));
  const prices = t.mock.method(stripe.prices, "create", async () => ({ id: "price_1" }));
  const session = { url: "https://checkout.stripe.com/a", id: "cs_1", status: "open" };
  const sessions = t.mock.method(stripe.checkout.sessions, "create", async () => session);
  t.mock.method(stripe.checkout.sessions, "retrieve", async () => session);
  assert.equal((await billing(checkout)).statusCode, 200);
  assert.equal((await billing(checkout)).statusCode, 200);
  assert.equal(sessions.mock.callCount(), 1);
  assert.equal(prices.mock.calls[0].arguments[0]?.unit_amount, 500);
  const params = sessions.mock.calls[0].arguments[0]!;
  assert.equal(params.customer, "cus_1");
  assert.equal(params.success_url, origin + "/me/subscriptions/?checkout=success&profileId=creator");
  assert.equal(params.subscription_data?.transfer_data?.destination, "acct_1");
  assert.equal(params.subscription_data?.metadata?.userId, viewer.userId);
  assert.equal(await hasMembership(viewer.userId, "creator"), false);
  session.status = "complete";
  assert.equal((await billing(checkout)).statusCode, 409);
  const portal = t.mock.method(stripe.billingPortal.sessions, "create", async () => ({ url: "https://billing.stripe.com/" }));
  assert.equal((await billing(request("POST /billing/portal", { customer: "other" }))).statusCode, 200);
  assert.equal(portal.mock.calls[0].arguments[0]?.customer, "cus_1");
});

test("signed webhooks reconcile latest payment, refund, cancellation and stale deliveries", async t => {
  const { stripe, records, secret } = await setup(t);
  const key = membershipKey(viewer.userId, "creator").SK;
  const metadata = { userId: viewer.userId, profileId: "creator", attemptId: "attempt_1" };
  records.set(key, {
    ...metadata, accountId: "acct_1", customerId: "cus_1", priceId: "price_1",
    mode: "test", provider: "stripe", status: "pending", revision: "first"
  });
  const subscription = {
    id: "sub_1", metadata, customer: "cus_1", status: "active", livemode: false,
    transfer_data: { destination: "acct_1" },
    items: { data: [{ current_period_end: periodEnd, price: { id: "price_1" }, quantity: 1 }] },
    latest_invoice: {
      id: "in_1", status: "paid", amount_paid: 500, currency: "usd",
      parent: { subscription_details: { metadata, subscription: "sub_1" } },
      lines: { data: [{ period: { end: periodEnd } }] }
    }
  };
  const retrieve = t.mock.method(stripe.subscriptions, "retrieve", async () => subscription);
  const charge = { paid: true, captured: true, refunded: false, disputed: false };
  t.mock.method(stripe.invoicePayments, "list", async () => ({
    data: [{
      amount_paid: 500, invoice: subscription.latest_invoice,
      payment: { payment_intent: { status: "succeeded", latest_charge: charge } }
    }]
  }));
  function signed(id: string, type = "customer.subscription.updated", object: unknown = subscription) {
    const payload = JSON.stringify({ id, type, livemode: false, data: { object } });
    const signature = stripe.webhooks.generateTestHeaderString({ payload, secret });
    return {
      ...request("POST /billing/webhook"),
      isBase64Encoded: true,
      body: Buffer.from(payload).toString("base64"),
      headers: { "stripe-signature": signature }
    };
  }
  const original = signed("evt_initial", "invoice.paid", subscription.latest_invoice);
  assert.equal((await webhook({ ...original, body: "tampered" })).statusCode, 400);
  assert.equal(retrieve.mock.callCount(), 0);
  assert.equal((await webhook(original)).statusCode, 200);
  assert.equal(await hasMembership(viewer.userId, "creator"), true);
  assert.equal((await webhook(original)).statusCode, 200);
  assert.equal(retrieve.mock.callCount(), 1);
  const offer = await billing(request("GET /billing/creators/{profileId}"));
  assert.equal(JSON.parse(offer.body!).membership.active, true);
  assert.doesNotMatch(offer.body!, /cus_1|acct_1|sub_1/);

  charge.refunded = true;
  await webhook(signed("evt_refund", "charge.refunded", { payment_intent: "pi_1" }));
  assert.equal(await hasMembership(viewer.userId, "creator"), false);
  charge.refunded = false;
  subscription.status = "canceled";
  await webhook(signed("evt_cancel", "customer.subscription.deleted"));
  await webhook(original);
  assert.equal(await hasMembership(viewer.userId, "creator"), false);
  assert.equal(records.get(key)?.status, "canceled");

  // A new reservation makes every event from the former subscription irrelevant.
  records.set(key, { ...records.get(key), attemptId: "attempt_2", status: "pending" });
  subscription.status = "active";
  await webhook(signed("evt_old"));
  assert.equal(records.get(key)?.status, "pending");
});
