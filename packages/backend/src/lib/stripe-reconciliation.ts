import type Stripe from "stripe";
import { getMembership, saveMembership, type Membership } from "./memberships.js";
import { type Billing, plan } from "./stripe-config.js";

const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === "string" ? value : value?.id;

function invoiceReference(invoice: Stripe.Invoice) {
  const details = invoice.parent?.subscription_details;
  if (!details) return;
  return { id: idOf(details.subscription), metadata: details.metadata };
}

/** Use signed events only to locate the record. Stripe can retry and reorder delivery. */
async function reference(stripe: Stripe, event: Stripe.Event) {
  switch (event.type) {
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.paused":
    case "customer.subscription.resumed":
    case "customer.subscription.deleted":
      return event.data.object;
    case "invoice.paid":
    case "invoice.payment_failed":
    case "invoice.voided":
    case "invoice.marked_uncollectible":
      return invoiceReference(event.data.object);
    case "charge.refunded":
    case "charge.dispute.created":
    case "charge.dispute.closed": {
      const intent = idOf(event.data.object.payment_intent);
      if (!intent) return;
      const payments = await stripe.invoicePayments.list({
        payment: { type: "payment_intent", payment_intent: intent },
        expand: ["data.invoice"],
        limit: 1
      });
      const invoice = payments.data[0]?.invoice;
      if (invoice && typeof invoice !== "string" && !invoice.deleted) {
        return invoiceReference(invoice);
      }
      return;
    }
  }
}

async function verifyPayment(
  stripe: Stripe,
  item: Membership,
  subscription: Stripe.Subscription
) {
  const [line] = subscription.items.data;
  const invoice = subscription.latest_invoice;
  if (subscription.status !== "active" || subscription.pause_collection ||
      subscription.items.data.length !== 1 || line.price.id !== item.priceId ||
      line.quantity !== 1 || idOf(subscription.transfer_data?.destination) !== item.accountId ||
      !invoice || typeof invoice === "string" || invoice.status !== "paid" ||
      invoice.currency !== plan.currency || invoice.amount_paid < plan.amountCents ||
      !invoice.lines.data.some(entry => entry.period.end === line.current_period_end)) {
    return false;
  }
  // An invoice can be marked paid out of band or later refunded. Require a
  // successful, captured payment for the actual invoice covering this period.
  const payments = await stripe.invoicePayments.list({
    invoice: invoice.id,
    status: "paid",
    expand: ["data.payment.payment_intent.latest_charge"]
  });
  return payments.data.some(({ payment, amount_paid }) => {
    const intent = payment.payment_intent;
    if (!intent || typeof intent === "string" || intent.status !== "succeeded") return false;
    const charge = intent.latest_charge;
    return !!charge && typeof charge !== "string" && charge.paid && charge.captured &&
      !charge.refunded && !charge.disputed && (amount_paid ?? 0) >= plan.amountCents;
  });
}

export async function reconcile(billing: Billing, event: Stripe.Event) {
  if (event.account || event.livemode !== (billing.mode === "live")) return;
  const ref = await reference(billing.stripe, event);
  if (!ref?.id || !ref.metadata) return;
  const { userId, profileId, attemptId } = ref.metadata;
  if (!userId || !profileId || !attemptId) return;

  const item = await getMembership(userId, profileId);
  if (!item || item.mode !== billing.mode || item.attemptId !== attemptId ||
      item.lastEventId === event.id || (item.subscriptionId && item.subscriptionId !== ref.id)) {
    return;
  }
  const subscription = await billing.stripe.subscriptions.retrieve(ref.id, {
    expand: ["latest_invoice"]
  });
  if (subscription.livemode !== event.livemode ||
      idOf(subscription.customer) !== item.customerId ||
      subscription.metadata.attemptId !== item.attemptId ||
      subscription.metadata.userId !== item.userId ||
      subscription.metadata.profileId !== item.profileId) {
    throw new Error("Stripe subscription identity mismatch.");
  }
  const end = subscription.items.data[0]?.current_period_end;
  const cancellation = subscription.cancel_at;
  const currentPeriodEnd = end && cancellation ? Math.min(end, cancellation) : end;
  const paymentVerified = await verifyPayment(billing.stripe, item, subscription);

  // A concurrent reconciliation must retry from the latest revision. An older
  // read cannot resurrect access after cancellation or replace a new attempt.
  await saveMembership({
    ...item,
    subscriptionId: subscription.id,
    status: subscription.status,
    currentPeriodEnd,
    cancelAtPeriodEnd: subscription.cancel_at_period_end || !!cancellation,
    paymentVerified,
    lastEventId: event.id
  }, item);
}
