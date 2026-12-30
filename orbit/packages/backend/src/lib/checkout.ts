import { randomUUID } from "node:crypto";
import { ensureCustomer, ensurePrice, getSeller } from "./billing-accounts.js";
import { requireEnv } from "./env.js";
import { json } from "./http.js";
import { getMembership, saveMembership, type Membership } from "./memberships.js";
import { getProfileById } from "./profiles.js";
import type { Billing } from "./stripe-config.js";

const busy = () => json(409, {
  code: "EXISTING_MEMBERSHIP",
  message: "Check your memberships before starting another payment."
});

async function openSession(billing: Billing, item: Membership) {
  // Retry an ambiguous response with identical parameters even if the operator
  // has since rotated a setting. Stripe rejects changed idempotent requests.
  const { origin, automaticTax, platformFeePercent } = item.checkoutTerms;
  const metadata = {
    attemptId: item.attemptId,
    userId: item.userId,
    profileId: item.profileId
  };
  const success = new URL("/me/subscriptions/", origin);
  success.searchParams.set("checkout", "success");
  success.searchParams.set("profileId", item.profileId);
  const session = await billing.stripe.checkout.sessions.create({
    mode: "subscription",
    metadata,
    customer: item.customerId,
    line_items: [{ price: item.priceId, quantity: 1 }],
    allowed_payment_method_types: ["card"],
    automatic_tax: { enabled: automaticTax },
    customer_update: { address: "auto" },
    subscription_data: {
      metadata,
      transfer_data: { destination: item.accountId },
      application_fee_percent: platformFeePercent
    },
    success_url: success.href,
    cancel_url: `${origin}/me/subscriptions/?checkout=cancel`
  }, { idempotencyKey: `membership:${item.attemptId}` });
  if (!session.url || session.status !== "open") return busy();
  await saveMembership({ ...item, sessionId: session.id }, item);
  return json(200, { url: session.url });
}

export async function startCheckout(billing: Billing, userId: string, profileId: string) {
  if (!billing.acceptingNewMemberships) return json(409, {
    code: "SALES_PAUSED", message: "New memberships are temporarily paused."
  });
  const previous = await getMembership(userId, profileId);
  if (previous && !["pending", "canceled", "incomplete_expired"].includes(previous.status)) {
    return busy();
  }
  const profile = await getProfileById(requireEnv("PROFILES_TABLE_NAME"), profileId);
  const seller = profile && profile.userId !== userId
    ? await getSeller(billing, profileId, "always") : undefined;
  if (!profile || profile.userId === userId || !seller?.ready) {
    return json(409, {
      code: "CREATOR_UNAVAILABLE",
      message: "This creator is not accepting memberships."
    });
  }

  // Reuse an abandoned session. A completed session may still be awaiting
  // its webhook, so only an expired session can be safely replaced.
  if (previous?.status === "pending") {
    if (previous.accountId !== seller.accountId) return busy();
    if (!previous.sessionId) return openSession(billing, previous);
    const session = await billing.stripe.checkout.sessions.retrieve(previous.sessionId);
    if (session.customer !== previous.customerId ||
        session.metadata?.attemptId !== previous.attemptId) return busy();
    if (session.status === "open" && session.url) return json(200, { url: session.url });
    if (session.status !== "expired") return busy();
  }

  const username = String(profile.username);
  const [customerId, priceId] = await Promise.all([
    ensureCustomer(billing, userId),
    ensurePrice(billing, seller, profileId, username)
  ]);
  // Reserve the attempt before contacting Checkout. Parallel requests either
  // lose the conditional write or use the same Stripe idempotency key.
  const item = await saveMembership({
    provider: "stripe",
    mode: billing.mode,
    userId,
    profileId,
    username,
    displayName: String(profile.displayName),
    customerId,
    accountId: seller.accountId,
    priceId,
    checkoutTerms: {
      origin: billing.origin,
      automaticTax: billing.automaticTax,
      platformFeePercent: billing.platformFeePercent
    },
    status: "pending",
    attemptId: randomUUID()
  }, previous);
  return openSession(billing, item);
}
