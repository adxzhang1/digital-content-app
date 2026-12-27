import test from "node:test";
import assert from "node:assert/strict";
import {
  canJoin,
  checkoutStatus,
  membershipLabel,
  membershipPrompt,
  monthlyPrice,
  needsBillingReview,
  stripeDestination,
} from "../src/features/billing/billing.ts";

test("guest pricing distinguishes disabled, unknown, test and live plans", () => {
  const plan = { amountCents: 500, currency: "usd" };
  assert.match(membershipPrompt(null), /aren’t available/);
  assert.doesNotMatch(membershipPrompt(undefined), /\$/);
  assert.match(membershipPrompt({ ...plan, mode: "test" }), /Test mode · \$5 USD per month/);
  assert.match(membershipPrompt({ ...plan, mode: "live" }), /^\$5 USD per month before tax/);
});

test("Stripe redirects are restricted by operation, host and scheme", () => {
  const links = [
    ["checkout", "https://checkout.stripe.com/c/pay/id#status"],
    ["connect", "https://connect.stripe.com/setup/s/id"],
    ["connect", "https://dashboard.stripe.com/express/foo"],
    ["portal", "https://billing.stripe.com/p/session/id"],
  ];
  for (const [action, link] of links) assert.equal(stripeDestination(action, link), link);
  for (const link of [
    undefined,
    "",
    "/checkout",
    "//checkout.stripe.com",
    "http://checkout.stripe.com",
    "https://checkout.stripe.com.example.org",
    "https://checkout.stripe.com:9200",
    "https://checkout.stripe.com@example.org",
    "https://evil.example@checkout.stripe.com",
    "https://billing.stripe.com/",
    "javascript:alert(1)",
  ]) assert.throws(() => stripeDestination("checkout", link), /Stripe/);
});

test("checkout requires an enabled offer and no open subscription", () => {
  const offer = { enabled: true, available: true, membership: null };
  assert.equal(canJoin(offer), true);
  assert.equal(canJoin({ ...offer, enabled: false }), false);
  assert.equal(canJoin({ ...offer, acceptingNewMemberships: false }), false);
  assert.equal(canJoin({ ...offer, available: false }), false);
  for (const status of ["active", "incomplete", "pending", "past_due", "unpaid", "paused", "unknown"]) {
    assert.equal(canJoin({ ...offer, membership: { active: false, status } }), false);
  }
  for (const status of ["incomplete_expired", "canceled"]) {
    assert.equal(canJoin({ ...offer, membership: { active: true, status } }), false);
    assert.equal(canJoin({ ...offer, membership: { active: false, status } }), true);
  }
});

test("a Checkout return is only confirmed for the matching active membership", () => {
  const data = {
    enabled: true,
    memberships: [
      { profileId: "guitar", active: true, status: "active" },
      { profileId: "piano", active: false, status: "active" },
      { profileId: "drums", active: false, status: "canceled" },
    ],
  };
  assert.equal(checkoutStatus(data, "guitar"), "confirmed");
  assert.equal(checkoutStatus(data, "piano"), "waiting");
  assert.equal(checkoutStatus(data, "flute"), "waiting");
  assert.equal(checkoutStatus(data, "drums"), "inactive");
  assert.equal(checkoutStatus(data, ""), null);
  assert.equal(checkoutStatus(data, "xx/xx"), null);
  assert.equal(checkoutStatus({ ...data, enabled: false }, "guitar"), null);
});

test("prices and period labels come from server amounts, dates and active flags", () => {
  assert.equal(monthlyPrice({ amountCents: 750, currency: "usd" }), "$7.50");
  assert.equal(monthlyPrice({ amountCents: 500, currency: "usd" }), "$5");
  const item = { active: true, currentPeriodEnd: 1893456000 };
  assert.match(membershipLabel(item), /^Renews /);
  assert.match(membershipLabel({ ...item, cancelAtPeriodEnd: true }), /^Ends /);
  assert.equal(membershipLabel({ active: false, status: "past_due" }), "Payment required");
  assert.equal(membershipLabel({ active: false, status: "canceled" }), "Ended");
  assert.equal(membershipLabel({ active: false, status: "active" }), "Access pending");
});

test("denied access does not imply automatic cancellation", () => {
  const waiting = { active: false, status: "active" };
  assert.equal(needsBillingReview(waiting), true);
  assert.equal(needsBillingReview({ ...waiting, active: true }), false);
  assert.equal(needsBillingReview({ ...waiting, accessIssue: "disputed" }), true);
  assert.equal(needsBillingReview({ ...waiting, accessIssue: "refunded", status: "canceled" }), false);
});

test("denied access never prompts a second purchase or indefinite confirmation", () => {
  for (const [accessIssue, label] of [
    ["disputed", "Payment disputed"],
    ["refunded", "Payment refunded"],
    ["paused", "Payments paused"],
  ]) {
    const membership = { profileId: "artist", status: "active", active: false, accessIssue };
    assert.equal(checkoutStatus({ enabled: true, memberships: [membership] }, "artist"), "inactive");
    assert.equal(membershipLabel(membership), label);
    assert.equal(canJoin({ enabled: true, available: true, membership }), false);
  }
});
