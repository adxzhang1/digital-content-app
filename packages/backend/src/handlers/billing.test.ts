import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { SSMClient } from "@aws-sdk/client-ssm";
import { documentClient } from "../lib/dynamodb.js";
import {
  canSellMembership, connectKey, hasMembership, isMember, membershipKey
} from "../lib/entitlements.js";
import { loadBilling } from "../lib/stripe-config.js";
import { handler as billing } from "./billing.js";
import { handler as webhook } from "./stripe-webhook.js";

const viewer = { firebaseUid: "firebase", userId: "viewer", profileId: "reader", emailVerified: true };
const creator = { firebaseUid: "other", userId: "artist", profileId: "creator", emailVerified: true };
const origin = "https://app.example.org";
const periodEnd = Math.floor(Date.now() / 1000) + 86400;
const dbKey = (row: Record<string, unknown>) => JSON.stringify([row.PK, row.SK]);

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
  const profiles = new Map<string, Record<string, unknown>>([
    ["PROFILE#creator", { ...creator, status: "ACTIVE", username: "artist", displayName: "Artist" }],
    ["PROFILE#reader", { ...viewer, status: "ACTIVE", username: "reader", displayName: "Reader" }]
  ]);
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      if (command.input.TableName === "profiles") {
        return { Item: profiles.get(command.input.Key!.PK) };
      }
      assert.equal(command.input.ConsistentRead, true);
      return { Item: records.get(dbKey(command.input.Key!)) };
    }
    if (command instanceof PutCommand) {
      const item = command.input.Item!;
      if (item.SK.startsWith("MEMBERSHIP#")) {
        const previous = records.get(dbKey(item));
        if (command.input.ExpressionAttributeValues?.[":previous"] !== previous?.revision) {
          throw new ConditionalCheckFailedException({ $metadata: {}, message: "Concurrent update" });
        }
        assert.match(command.input.ConditionExpression!, previous ? /#rev/ : /attribute_not_exists/);
      }
      records.set(dbKey(item), item);
      return {};
    }
    if (command instanceof QueryCommand) {
      const prefix = command.input.ExpressionAttributeValues![":prefix"];
      assert.equal(prefix, "MEMBERSHIP#test#");
      assert.equal(command.input.Limit, 60);
      const after = command.input.ExclusiveStartKey?.SK ?? "";
      const rows = Array.from(records.values())
        .filter(item => item.PK === command.input.ExpressionAttributeValues![":viewer"])
        .filter(item => String(item.SK).startsWith(prefix) && String(item.SK) > after);
      const Items = rows.slice(0, command.input.Limit);
      return {
        Items,
        LastEvaluatedKey: rows.length > Items.length ? { SK: Items.at(-1)!.SK } : undefined
      };
    }
    assert.ok(command instanceof UpdateCommand);
    const { Key, ExpressionAttributeValues: values } = command.input;
    const row = { ...records.get(dbKey(Key!)), accountId: values![":account"] };
    if (":ready" in values!) {
      Object.assign(row, { ready: values![":ready"], readyUntil: values![":until"] });
    }
    if (":price" in values!) Object.assign(row, { priceId: values![":price"] });
    records.set(dbKey(Key!), row);
    return {};
  });
  const config = await loadBilling();
  assert.ok(config);
  const { stripe } = config;
  // Guard every SDK instance, including a replacement after config rotation.
  const network = t.mock.method(Object.getPrototypeOf(stripe.getApiField("httpClient")), "makeRequest", () => {
    assert.fail("A Stripe request escaped the local mocks.");
  });
  t.after(() => assert.equal(network.mock.callCount(), 0));
  t.mock.method(stripe.accounts, "retrieve", async (id: string) => ({
    id, payouts_enabled: true, charges_enabled: true, details_submitted: true,
    capabilities: { transfers: "active" }
  }));
  return { records, stripe, config, profiles };
}

test("disabled endpoints require login and cannot contact Stripe or grant access", async () => {
  delete process.env.STRIPE_MODE;
  const event = request("GET /me/memberships");
  assert.equal((await billing({ ...event, requestContext: {} } as APIGatewayProxyEventV2)).statusCode, 401);
  const result = JSON.parse((await billing(event)).body!);
  assert.equal(result.enabled, false);
  assert.equal(result.acceptingNewMemberships, false);
  assert.equal(result.platformFeePercent, null);
  assert.equal(result.portalAvailable, false);
  const offer = JSON.parse((await billing(request("GET /billing/creators/{profileId}"))).body!);
  assert.equal(offer.available, false);
  assert.equal(offer.membership, null);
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
  assert.equal(isMember({ ...valid, currentPeriodStart: periodEnd - 172800 }), true);
  assert.equal(isMember({ ...valid, cancelAtPeriodEnd: true }), true);
  for (const change of [
    { paymentVerified: false }, { currentPeriodEnd: 1 }, { currentPeriodEnd: Infinity },
    { currentPeriodStart: periodEnd - 3600 }, { currentPeriodStart: 0 }, { currentPeriodStart: NaN },
    { status: "ACTIVE" }, { status: "past_due" }, { status: "trialing" },
    { provider: "demo" }, { subscriptionId: "" }, { mode: "live" }, { accessIssue: "disputed" }
  ]) assert.equal(isMember({ ...valid, ...change }), false);
  const previousPeriod = {
    subscriptionId: valid.subscriptionId, chargeId: "ch_1", paymentVerified: true,
    currentPeriodStart: periodEnd - 172800, currentPeriodEnd: periodEnd
  };
  const prepaid = { ...valid, previousPeriod, currentPeriodStart: periodEnd, currentPeriodEnd: periodEnd + 86400 };
  assert.equal(isMember(prepaid), true);
  assert.equal(isMember({ ...prepaid, status: "past_due" }), false);
  assert.equal(isMember({ ...prepaid, collectionPaused: true }), false);
  for (const change of [
    { subscriptionId: "sub_other" }, { chargeId: "" }, { paymentVerified: false },
    { currentPeriodStart: NaN }, { currentPeriodEnd: periodEnd + 1 }, { accessIssue: "refunded" }
  ]) assert.equal(isMember({ ...prepaid, previousPeriod: { ...previousPeriod, ...change } }), false);
  process.env.STRIPE_MODE = "live";
  assert.equal(isMember(valid), false);
  assert.equal(isMember(prepaid), false);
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
    records.set(dbKey(key), {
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
  records.set(dbKey(connectKey("creator")), { accountId: "acct_1" });
  const checkout = request("POST /billing/checkout", { profileId: "creator" });
  assert.equal((await billing(request("POST /billing/checkout", { profileId: "reader" }))).statusCode, 400);
  assert.equal((await billing(request("POST /billing/checkout", { profileId: "creator", amount: 1 }))).statusCode, 400);
  t.mock.method(stripe.customers, "create", async () => ({ id: "cus_1" }));
  const prices = t.mock.method(stripe.prices, "create", async () => ({ id: "price_1" }));
  const session = { url: "https://checkout.stripe.com/a", id: "cs_1", status: "open" };
  const sessions = t.mock.method(stripe.checkout.sessions, "create", async () => session);
  t.mock.method(stripe.checkout.sessions, "retrieve", async () => ({
    ...session, customer: "cus_1", metadata: sessions.mock.calls[0].arguments[0]?.metadata
  }));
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

const checkout = () => billing(request("POST /billing/checkout", { profileId: "creator" }));

function checkoutMocks(t: TestContext, fixture: Awaited<ReturnType<typeof setup>>) {
  const { stripe, records } = fixture;
  records.set(dbKey(connectKey("creator")), { accountId: "acct_1", priceId: "price_1" });
  t.mock.method(stripe.customers, "create", async () => ({ id: "cus_1" }));
  const session = {
    id: "cs_1", mode: "subscription", status: "open",
    url: "https://checkout.stripe.com/pay/session", customer: "cus_1"
  };
  const sessions = t.mock.method(stripe.checkout.sessions, "create", async () => session);
  t.mock.method(stripe.checkout.sessions, "retrieve", async () => ({
    ...session, metadata: sessions.mock.calls[0].arguments[0]?.metadata
  }));
  return { session, sessions };
}

test("a timeout retries the same reserved terms, an expired session starts a new attempt", async t => {
  const fixture = await setup(t);
  const { sessions, session } = checkoutMocks(t, fixture);
  t.mock.method(console, "error", () => {});
  sessions.mock.mockImplementationOnce(async () => { throw new Error("Timeout"); });
  assert.equal((await checkout()).statusCode, 503);
  const original = fixture.config.platformFeePercent;
  t.after(() => { fixture.config.platformFeePercent = original; });
  fixture.config.platformFeePercent = 12;
  assert.equal((await checkout()).statusCode, 200);
  const [first, repeated] = sessions.mock.calls;
  assert.deepEqual(repeated.arguments, first.arguments);
  assert.equal(first.arguments[0]?.subscription_data?.application_fee_percent, original);
  session.status = "expired";
  sessions.mock.mockImplementationOnce(async () => ({ ...session, id: "cs_2", status: "open" }));
  assert.equal((await checkout()).statusCode, 200);
  const replacement = sessions.mock.calls[2].arguments;
  assert.notEqual(replacement[1]?.idempotencyKey, first.arguments[1]?.idempotencyKey);
  assert.equal(replacement[0]?.subscription_data?.application_fee_percent, 12);
  assert.equal(await hasMembership(viewer.userId, "creator"), false);
});

test("a creator with a disconnected payout account can still manage their own purchases", async t => {
  const fixture = await setup(t);
  checkoutMocks(t, fixture);
  assert.equal((await checkout()).statusCode, 200);
  fixture.records.set(dbKey(connectKey(viewer.profileId)), { accountId: "acct_disabled" });
  t.mock.method(console, "warn", () => {});
  t.mock.method(fixture.stripe.accounts, "retrieve", async () => { throw new Error("Unavailable"); });
  const data = JSON.parse((await billing(request("GET /me/memberships"))).body!);
  assert.equal(data.creatorStatus, "unavailable");
  assert.equal(data.portalAvailable, true);
  t.mock.method(fixture.stripe.billingPortal.sessions, "create", async () => ({
    url: "https://billing.stripe.com/"
  }));
  assert.equal((await billing(request("POST /billing/portal"))).statusCode, 200);
});

// Start at the real authenticated Checkout handler. Use its generated metadata
// in signed events and model Stripe's current state separately from snapshots.
async function lifecycle(t: TestContext) {
  const fixture = await setup(t);
  const { stripe, records, config } = fixture;
  const { sessions, session } = checkoutMocks(t, fixture);
  assert.equal((await checkout()).statusCode, 200);
  const parameters = sessions.mock.calls[0].arguments[0]!;
  const metadata = parameters.subscription_data!.metadata!;
  assert.deepEqual(metadata, parameters.metadata);
  const period = { start: periodEnd - 2 * 86400, end: periodEnd };
  const line = {
    id: "si_1", price: { id: "price_1" }, quantity: 1,
    current_period_start: period.start, current_period_end: period.end
  };
  const invoice = {
    id: "in_1", customer: "cus_1", status: "paid", amount_paid: 500, currency: "usd",
    parent: { subscription_details: { metadata, subscription: "sub_1" } },
    lines: { data: [{
      period,
      parent: { subscription_item_details: { subscription_item: line.id } },
      pricing: { price_details: { price: "price_1" } }
    }] }
  };
  const subscription = {
    id: "sub_1", metadata, customer: "cus_1", status: "active", livemode: false,
    cancel_at: null as number | null, cancel_at_period_end: false,
    transfer_data: { destination: "acct_1" }, items: { data: [line] }, latest_invoice: invoice
  };
  const retrieve = t.mock.method(stripe.subscriptions, "retrieve", async () => subscription);
  const charge = {
    id: "ch_1", payment_intent: "pi_1", paid: true, captured: true,
    refunded: false, disputed: false, currency: "usd", amount_captured: 500
  };
  const dispute = { id: "dp_1", charge: charge.id, payment_intent: "pi_1", status: "under_review" };
  const disputes = t.mock.method(stripe.disputes, "list", async () => ({ data: [dispute], has_more: false }));
  t.mock.method(stripe.invoices, "retrieve", async () => invoice);
  const intent = { id: "pi_1", customer: "cus_1", status: "succeeded", latest_charge: charge };
  const allocation = {
    amount_paid: 500, invoice, currency: "usd", status: "paid",
    payment: { type: "payment_intent", payment_intent: intent }
  };
  const payments = t.mock.method(stripe.invoicePayments, "list", async () => ({
    data: [allocation]
  }));
  function signed(
    id: string, type = "customer.subscription.updated", object: unknown = subscription,
    created = Math.floor(Date.now() / 1000)
  ) {
    const payload = JSON.stringify({ id, type, created, livemode: false, data: { object } });
    const signature = stripe.webhooks.generateTestHeaderString({
      payload, secret: config.webhookSecret
    });
    return {
      ...request("POST /billing/webhook"),
      isBase64Encoded: true,
      body: Buffer.from(payload).toString("base64"),
      headers: { "stripe-signature": signature }
    };
  }
  const active = () => hasMembership(viewer.userId, "creator");
  const summary = async () => {
    const result = await billing(request("GET /me/memberships"));
    assert.equal(result.statusCode, 200);
    assert.doesNotMatch(result.body!, /cus_1|acct_1|sub_1|ch_[12]|pi_[12]|attemptId|checkoutTerms|previousPeriod/);
    return JSON.parse(result.body!).memberships[0];
  };
  const key = dbKey(membershipKey(viewer.userId, "creator"));
  const completed = { ...session, metadata, status: "complete", subscription: subscription.id };
  return {
    signed, active, summary, completed, records, key, retrieve,
    invoice, line, period, subscription, charge, dispute, allocation, payments, intent, disputes
  };
}

test("Checkout and renewal events use current billing state and ignore duplicates", async t => {
  const { signed, active, summary, completed, retrieve, invoice, line, period, subscription } =
    await lifecycle(t);
  const original = signed("evt_session", "checkout.session.completed", completed);
  assert.equal((await webhook({ ...original, body: "tampered" })).statusCode, 400);
  await webhook(signed("evt_unrelated", "checkout.session.completed", { ...completed, id: "other" }));
  assert.equal(retrieve.mock.callCount(), 0);
  assert.equal(await active(), false);
  assert.equal((await webhook(original)).statusCode, 200);
  assert.equal(await active(), true);
  assert.equal(await hasMembership("other", "creator"), false);
  assert.equal((await summary()).active, true);
  await webhook(signed("evt_invoice", "invoice.paid", invoice));
  await webhook(original);
  assert.equal(retrieve.mock.callCount(), 2);

  const delayed = signed("evt_late");
  subscription.status = "past_due";
  invoice.status = "open";
  invoice.amount_paid = 0;
  await webhook(signed("evt_failed", "invoice.payment_failed", invoice));
  assert.equal(await active(), false);
  assert.equal((await summary()).status, "past_due");
  assert.equal((await checkout()).statusCode, 409);
  await webhook(delayed);
  assert.equal(await active(), false);

  subscription.status = "active";
  invoice.status = "paid";
  invoice.amount_paid = 500;
  line.current_period_end += 30 * 86400;
  await webhook(signed("evt_stale_line"));
  assert.equal(await active(), false);
  period.end = line.current_period_end;
  await webhook(signed("evt_payment", "invoice_payment.paid", { invoice: invoice.id }));
  assert.equal(await active(), true);
  assert.equal((await summary()).currentPeriodEnd, period.end);
});

test("a paid cancellation keeps access only through the shortened period and cannot be resurrected", async t => {
  const { signed, active, summary, line, subscription } = await lifecycle(t);
  subscription.cancel_at = periodEnd - 3600;
  line.current_period_end = subscription.cancel_at;
  await webhook(signed("evt_scheduled"));
  assert.equal(await active(), true);
  assert.equal((await summary()).cancelAtPeriodEnd, true);
  assert.equal((await summary()).currentPeriodEnd, subscription.cancel_at);
  subscription.status = "canceled";
  await webhook(signed("evt_cancel", "customer.subscription.deleted"));
  assert.equal(await active(), false);
  subscription.status = "active";
  await webhook(signed("evt_old"));
  assert.equal((await summary()).status, "canceled");
  assert.equal((await checkout()).statusCode, 200);
  await webhook(signed("evt_old_after_rejoin"));
  assert.equal(await active(), false);
});

test("pending and lost disputes block access, a win restores it, full refunds revoke it", async t => {
  const { signed, active, summary, dispute, charge } = await lifecycle(t);
  await webhook(signed("evt_start"));
  assert.equal(await active(), true);
  charge.disputed = true;
  await webhook(signed("evt_dispute", "charge.dispute.created", dispute));
  assert.equal((await summary()).accessIssue, "disputed");
  assert.equal(await active(), false);
  dispute.status = "lost";
  await webhook(signed("evt_lost", "charge.dispute.closed", dispute));
  assert.equal(await active(), false);
  dispute.status = "won";
  await webhook(signed("evt_won", "charge.dispute.closed", dispute));
  assert.equal(await active(), true);
  assert.equal((await summary()).accessIssue, undefined);
  charge.refunded = true;
  await webhook(signed("evt_refund", "charge.refunded", charge));
  assert.equal(await active(), false);
  assert.equal((await summary()).accessIssue, "refunded");
});

test("a stale reconciliation cannot overwrite a concurrent revocation", async t => {
  const { signed, active, records, key, retrieve, subscription } = await lifecycle(t);
  t.mock.method(console, "error", () => {});
  const stale = signed("evt_stale");
  retrieve.mock.mockImplementationOnce(async () => {
    const saved = records.get(key)!;
    records.set(key, { ...saved, revision: "newer", status: "canceled" });
    return subscription;
  });
  assert.equal((await webhook(stale)).statusCode, 503);
  assert.equal((await webhook(stale)).statusCode, 200);
  assert.equal(records.get(key)?.revision, "newer");
  assert.equal(await active(), false);
});

test("suspension stops new Checkout and Connect links but still permits cancellation", async t => {
  const fixture = await setup(t);
  const { stripe, profiles } = fixture;
  const { sessions } = checkoutMocks(t, fixture);
  const offer = async () => JSON.parse((await billing(request("GET /billing/creators/{profileId}"))).body!);
  assert.equal((await offer()).available, true);
  assert.equal((await checkout()).statusCode, 200);
  const target = profiles.get("PROFILE#creator")!;
  target.status = "SUSPENDED";
  assert.equal((await offer()).available, false);
  assert.equal((await checkout()).statusCode, 409);
  assert.equal((await billing(request("POST /billing/connect", {}, creator))).statusCode, 403);
  target.status = "ACTIVE";
  profiles.get("PROFILE#reader")!.deletedAt = new Date().toISOString();
  assert.equal((await offer()).available, false);
  assert.equal((await checkout()).statusCode, 403);
  assert.equal((await billing(request("POST /billing/connect"))).statusCode, 403);
  assert.equal(sessions.mock.callCount(), 1);
  const data = JSON.parse((await billing(request("GET /me/memberships"))).body!);
  assert.equal(data.creatorStatus, "unavailable");
  assert.equal(data.portalAvailable, true);
  t.mock.method(stripe.billingPortal.sessions, "create", async () => ({ url: "https://billing.stripe.com/" }));
  assert.equal((await billing(request("POST /billing/portal"))).statusCode, 200);
});

test("a sales pause blocks new links while webhooks, access and the portal keep working", async t => {
  const { signed, active } = await lifecycle(t);
  const config = await loadBilling();
  assert.ok(config);
  const original = config.acceptingNewMemberships;
  t.after(() => { config.acceptingNewMemberships = original; });
  config.acceptingNewMemberships = false;
  const offer = JSON.parse((await billing(request("GET /billing/creators/{profileId}"))).body!);
  assert.equal(offer.enabled, true);
  assert.equal(offer.available, false);
  assert.equal(offer.acceptingNewMemberships, false);
  assert.equal(JSON.parse((await checkout()).body!).code, "SALES_PAUSED");
  assert.equal((await webhook(signed("evt_paid"))).statusCode, 200);
  assert.equal(await active(), true);
  t.mock.method(config.stripe.billingPortal.sessions, "create", async () => ({ url: "https://billing.stripe.com/" }));
  assert.equal((await billing(request("POST /billing/portal"))).statusCode, 200);
});

test("paid notice retries until both invoice and captured card payment become visible", async t => {
  const { signed, active, invoice, payments, charge, intent, allocation, retrieve } = await lifecycle(t);
  t.mock.method(console, "error", () => {});
  const paid = signed("evt_paid", "invoice.paid", invoice);
  invoice.status = "open";
  assert.equal((await webhook(paid)).statusCode, 503);
  invoice.status = "paid";
  payments.mock.mockImplementationOnce(async () => ({ data: [] }));
  assert.equal((await webhook(paid)).statusCode, 503);
  assert.equal(await active(), false);
  charge.amount_captured = 100;
  assert.equal((await webhook(paid)).statusCode, 503);
  charge.amount_captured = 500;
  intent.customer = "cus_other";
  assert.equal((await webhook(paid)).statusCode, 503);
  intent.customer = "cus_1";
  allocation.currency = "eur";
  assert.equal((await webhook(paid)).statusCode, 503);
  allocation.currency = "usd";
  assert.equal(await active(), false);
  assert.equal((await webhook(paid)).statusCode, 200);
  assert.equal(await active(), true);
  const calls = retrieve.mock.callCount();
  assert.equal((await webhook(paid)).statusCode, 200);
  assert.equal(retrieve.mock.callCount(), calls);
});

test("a late or repeated refund only affects the charge in its own paid period", async t => {
  const {
    signed, active, summary, charge, invoice, line, intent, period, allocation, payments,
    retrieve, subscription
  } = await lifecycle(t);
  t.mock.method(console, "error", () => {});
  const first = structuredClone(allocation);
  const oldSubscription = structuredClone(subscription);
  const lateRefund = { ...charge, refunded: true };
  const refund = signed("evt_refund_first", "charge.refunded", lateRefund);
  assert.equal((await webhook(signed("evt_first"))).statusCode, 200);
  assert.equal(await active(), true);
  // The signed full refund is authoritative even if the expanded charge is stale.
  assert.equal((await webhook(refund)).statusCode, 200);
  assert.equal(await active(), false);
  await webhook(signed("evt_delayed_update"));
  assert.equal((await summary()).accessIssue, "refunded");
  assert.equal(await active(), false);

  const nextInvoice = structuredClone(invoice);
  nextInvoice.id = "in_2";
  const nextPeriod = { start: period.end, end: period.end + 30 * 86400 };
  nextInvoice.lines.data[0].period = nextPeriod;
  const paid = signed("evt_second", "invoice.paid", nextInvoice);
  // A fresh invoice can precede the subscription API's new period.
  assert.equal((await webhook(paid)).statusCode, 503);
  assert.equal((await summary()).currentPeriodEnd, periodEnd);
  Object.assign(period, nextPeriod);
  invoice.id = nextInvoice.id;
  line.current_period_start = period.start;
  line.current_period_end = period.end;
  intent.id = "pi_2";
  Object.assign(charge, { id: "ch_2", payment_intent: intent.id });
  assert.equal((await webhook(paid)).statusCode, 200);
  assert.equal(await active(), false, "future period must not grant early access");
  retrieve.mock.mockImplementationOnce(async () => oldSubscription);
  const stale = signed("evt_stale", "customer.subscription.updated", oldSubscription);
  assert.equal((await webhook(stale)).statusCode, 503);
  assert.equal((await summary()).currentPeriodEnd, nextPeriod.end);
  assert.equal((await webhook(stale)).statusCode, 200);
  payments.mock.mockImplementationOnce(async () => ({ data: [first] }));
  assert.equal((await webhook(signed("evt_delayed_refund", "charge.refunded", lateRefund))).statusCode, 200);
  assert.equal((await summary()).currentPeriodEnd, nextPeriod.end);
  t.mock.timers.enable({ apis: ["Date"], now: (period.start + 1) * 1000 });
  assert.equal(await active(), true);
  t.mock.timers.tick(30 * 86400 * 1000);
  assert.equal(await active(), false);
});

// Advance the live provider objects independently of signed event snapshots.
// No extra webhook should be necessary when the prepaid month actually starts.
async function adjacentPeriods(t: TestContext) {
  const fixture = await lifecycle(t);
  const { allocation, charge, invoice, intent, line, period, signed, subscription } = fixture;
  t.mock.method(console, "error", () => {});
  assert.equal((await webhook(signed("evt_first_paid"))).statusCode, 200);
  const previous = structuredClone({ allocation, charge, subscription });
  const nextPeriod = { start: period.end, end: period.end + 30 * 86400 };
  invoice.id = "in_2";
  Object.assign(period, nextPeriod);
  intent.id = "pi_2";
  Object.assign(charge, { id: "ch_2", payment_intent: intent.id });
  const paid = signed("evt_prepaid", "invoice.paid", invoice);
  const advance = () => {
    line.current_period_start = nextPeriod.start;
    line.current_period_end = nextPeriod.end;
    return webhook(paid);
  };
  const boundary = () => t.mock.timers.enable({ apis: ["Date"], now: nextPeriod.start * 1000 });
  return { ...fixture, previous, paid, advance, boundary };
}

test("an early renewal never interrupts paid access, even when invoice and item reads disagree", async t => {
  const { signed, active, summary, period, advance, boundary, previous, retrieve, subscription } =
    await adjacentPeriods(t);
  // The invoice advances before the item.
  assert.equal((await webhook(signed("evt_update_pending"))).statusCode, 503);
  assert.equal(await active(), true);
  assert.equal((await summary()).currentPeriodEnd, period.start);
  // Next, the item advances but the old invoice is still expanded.
  retrieve.mock.mockImplementationOnce(async () => ({
    ...subscription, latest_invoice: previous.subscription.latest_invoice
  }));
  assert.equal((await advance()).statusCode, 503);
  assert.equal(await active(), true);
  assert.equal((await summary()).currentPeriodEnd, period.start);
  assert.equal((await advance()).statusCode, 200);
  assert.equal(await active(), true);
  assert.equal((await summary()).currentPeriodEnd, period.end);
  assert.equal((await summary()).active, true);
  boundary();
  assert.equal(await active(), true);
  t.mock.timers.tick(30 * 86400 * 1000);
  assert.equal(await active(), false);
});

test("refunding the prepaid charge preserves only the first paid period", async t => {
  const { signed, active, summary, charge, period, advance, boundary, subscription, previous, retrieve } =
    await adjacentPeriods(t);
  const refund = signed("evt_refund_next", "charge.refunded", { ...charge, refunded: true });
  // The refund event can beat the subscription's renewal. Do not consume
  // this signal against the old payment even if the old invoice still loads.
  retrieve.mock.mockImplementationOnce(async () => previous.subscription);
  assert.equal((await webhook(refund)).statusCode, 503);
  assert.equal(await active(), true);
  assert.equal((await advance()).statusCode, 200);
  assert.equal((await webhook(refund)).statusCode, 200);
  Object.assign(subscription, { pause_collection: { behavior: "void" } });
  assert.equal((await webhook(signed("evt_pause"))).statusCode, 200);
  assert.equal(await active(), false);
  assert.equal((await summary()).accessIssue, "paused");
  Object.assign(subscription, { pause_collection: null });
  assert.equal((await webhook(signed("evt_stale_charge"))).statusCode, 200);
  assert.equal(await active(), true);
  assert.equal((await summary()).accessIssue, undefined);
  assert.equal((await summary()).currentPeriodEnd, period.start);
  boundary();
  assert.equal(await active(), false);
  assert.equal((await summary()).accessIssue, "refunded");
});

test("a signed first-period refund revokes immediately despite a regressing read and preserves renewal", async t => {
  const { signed, active, summary, previous, advance, boundary, payments, retrieve } = await adjacentPeriods(t);
  assert.equal((await advance()).statusCode, 200);
  const refund = signed("evt_old_refund", "charge.refunded", { ...previous.charge, refunded: true });
  payments.mock.mockImplementationOnce(async () => ({ data: [previous.allocation] }));
  retrieve.mock.mockImplementationOnce(async () => previous.subscription);
  assert.equal((await webhook(refund)).statusCode, 503);
  assert.equal(await active(), false);
  payments.mock.mockImplementationOnce(async () => ({ data: [previous.allocation] }));
  assert.equal((await webhook(refund)).statusCode, 200);
  assert.equal((await summary()).accessIssue, "refunded");
  assert.equal(await active(), false);
  boundary();
  assert.equal(await active(), true);
  assert.equal((await summary()).accessIssue, undefined);
});

test("an earlier dispute stays isolated from a prepaid renewal and requires a verified win", async t => {
  const { signed, active, summary, dispute, previous, advance, payments, disputes, boundary } =
    await adjacentPeriods(t);
  assert.equal((await advance()).statusCode, 200);
  const send = (id: string, type: string) => {
    payments.mock.mockImplementationOnce(async () => ({ data: [previous.allocation] }));
    return webhook(signed(id, type, dispute));
  };
  assert.equal((await send("evt_open", "charge.dispute.created")).statusCode, 200);
  assert.equal(await active(), false);
  assert.equal((await summary()).accessIssue, "disputed");
  assert.equal((await webhook(signed("evt_other_update"))).statusCode, 200);
  assert.equal(await active(), false);
  dispute.status = "won";
  disputes.mock.mockImplementationOnce(async () => ({ data: [], has_more: false }));
  assert.equal((await send("evt_won", "charge.dispute.closed")).statusCode, 503);
  assert.equal(await active(), false);
  assert.equal((await send("evt_won", "charge.dispute.closed")).statusCode, 200);
  assert.equal(await active(), true);
  boundary();
  assert.equal(await active(), true);
});

test("a cancellation inside the first paid period caps both periods", async t => {
  const { signed, active, summary, subscription, advance } = await adjacentPeriods(t);
  assert.equal((await advance()).statusCode, 200);
  subscription.cancel_at = periodEnd - 3600;
  assert.equal((await webhook(signed("evt_scheduled"))).statusCode, 200);
  assert.equal(await active(), true);
  assert.equal((await summary()).currentPeriodEnd, subscription.cancel_at);
  assert.equal((await summary()).cancelAtPeriodEnd, true);
  t.mock.timers.enable({ apis: ["Date"], now: subscription.cancel_at * 1000 });
  assert.equal(await active(), false);
  t.mock.timers.tick(3600 * 1000);
  assert.equal(await active(), false);
});

test("a terminal cancellation removes both paid periods despite later renewal events", async t => {
  const { signed, active, subscription, advance, boundary } = await adjacentPeriods(t);
  assert.equal((await advance()).statusCode, 200);
  const deleted = signed("evt_deleted", "customer.subscription.deleted", { ...subscription, status: "canceled" });
  assert.equal((await webhook(deleted)).statusCode, 200);
  assert.equal(await active(), false);
  assert.equal((await webhook(signed("evt_old_active"))).statusCode, 200);
  boundary();
  assert.equal(await active(), false);
});

test("unrelated invoices are acknowledged and missing charge lookups only retry briefly", async t => {
  const { signed, payments, retrieve, charge } = await lifecycle(t);
  t.mock.method(console, "error", () => {});
  assert.equal((await webhook(signed("evt_other", "invoice.paid", { id: "in_other" }))).statusCode, 200);
  payments.mock.mockImplementation(async () => ({ data: [] }));
  const recent = signed("evt_missing", "charge.refunded", charge);
  assert.equal((await webhook(recent)).statusCode, 503);
  const old = signed("evt_missing", "charge.refunded", charge, Math.floor(Date.now() / 1000) - 3601);
  assert.equal((await webhook(old)).statusCode, 200);
  assert.equal(retrieve.mock.callCount(), 0);
});

test("a dispute blocks access before charge and dispute reads converge, then a win restores it", async t => {
  const { signed, active, dispute, disputes, summary } = await lifecycle(t);
  t.mock.method(console, "error", () => {});
  await webhook(signed("evt_first"));
  const created = signed("evt_new", "charge.dispute.created", dispute);
  disputes.mock.mockImplementationOnce(async () => ({ data: [], has_more: false }));
  assert.equal((await webhook(created)).statusCode, 503);
  assert.equal(await active(), false);
  assert.equal((await summary()).accessIssue, "disputed");
  assert.equal((await webhook(created)).statusCode, 200);
  assert.equal(await active(), false);
  const won = signed("evt_won", "charge.dispute.closed", { ...dispute, status: "won" });
  assert.equal((await webhook(won)).statusCode, 503);
  assert.equal(await active(), false);
  dispute.status = "won";
  assert.equal((await webhook(won)).statusCode, 200);
  assert.equal(await active(), true);
});

test("a signed final cancellation wins over a stale active API response", async t => {
  const { signed, subscription, active, summary } = await lifecycle(t);
  await webhook(signed("evt_first"));
  assert.equal(await active(), true);
  const final = signed("evt_deleted", "customer.subscription.deleted", { ...subscription, status: "canceled" });
  assert.equal((await webhook(final)).statusCode, 200);
  assert.equal(await active(), false);
  await webhook(signed("evt_active_replay"));
  assert.equal((await summary()).status, "canceled");
});
