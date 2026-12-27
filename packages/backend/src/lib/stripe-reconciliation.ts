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

async function paymentReference(
  stripe: Stripe, invoice: Stripe.InvoicePayment["invoice"] | undefined
) {
  if (!invoice) return;
  const value = typeof invoice === "string" ? await stripe.invoices.retrieve(invoice) : invoice;
  if (!value.deleted) return invoiceReference(value);
}

/** Use signed events only to locate the record. Stripe can retry and reorder delivery. */
async function reference(stripe: Stripe, event: Stripe.Event) {
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object;
      if (session.mode !== "subscription") return;
      return { id: idOf(session.subscription), metadata: session.metadata };
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.paused":
    case "customer.subscription.resumed":
    case "customer.subscription.deleted":
      return event.data.object;
    case "invoice.paid":
    case "invoice.payment_failed":
    case "invoice.payment_action_required":
    case "invoice.voided":
    case "invoice.marked_uncollectible":
      return invoiceReference(event.data.object);
    case "invoice_payment.paid":
      return paymentReference(stripe, event.data.object.invoice);
    case "charge.refunded":
    case "charge.dispute.created":
    case "charge.dispute.updated":
    case "charge.dispute.closed": {
      const intent = idOf(event.data.object.payment_intent);
      if (!intent) return;
      const payments = await stripe.invoicePayments.list({
        payment: { type: "payment_intent", payment_intent: intent },
        expand: ["data.invoice"],
        limit: 1
      });
      return paymentReference(stripe, payments.data[0]?.invoice);
    }
  }
}

type PaymentCheck = { paymentVerified: boolean; accessIssue?: Membership["accessIssue"] };
const unverified: PaymentCheck = { paymentVerified: false };

async function disputesResolved(stripe: Stripe, charge: Stripe.Charge) {
  if (!charge.disputed) return true;
  // The charge flag alone does not prove how the case ended. Only restore
  // access if Stripe confirms every dispute is closed in the seller's favor.
  const disputes = await stripe.disputes.list({ charge: charge.id, limit: 10 });
  return !disputes.has_more && disputes.data.length > 0 && disputes.data.every(dispute =>
    idOf(dispute.charge) === charge.id &&
    ["won", "warning_closed", "prevented"].includes(dispute.status)
  );
}

async function verifyPayment(
  stripe: Stripe,
  item: Membership,
  subscription: Stripe.Subscription
): Promise<PaymentCheck> {
  if (subscription.status === "paused" ||
      (subscription.status === "active" && subscription.pause_collection)) {
    return { paymentVerified: false, accessIssue: "paused" };
  }
  const [line] = subscription.items.data;
  const invoice = subscription.latest_invoice;
  if (subscription.status !== "active" ||
      subscription.items.data.length !== 1 || line.price.id !== item.priceId ||
      line.quantity !== 1 || idOf(subscription.transfer_data?.destination) !== item.accountId ||
      !invoice || typeof invoice === "string" || invoice.status !== "paid" ||
      idOf(invoice.customer) !== item.customerId || invoiceReference(invoice)?.id !== subscription.id ||
      invoice.currency !== plan.currency || invoice.amount_paid < plan.amountCents ||
      // A scheduled cancellation can shorten the subscription period. Check
      // coverage by the paid line, never just the date of an unrelated charge.
      !invoice.lines.data.some(entry =>
        entry.parent?.subscription_item_details?.subscription_item === line.id &&
        idOf(entry.pricing?.price_details?.price) === item.priceId &&
        entry.period.start <= line.current_period_start &&
        entry.period.end >= line.current_period_end
      )) {
    return unverified;
  }
  // An invoice can be marked paid out of band or later refunded. Require a
  // successful, captured payment for the actual invoice covering this period.
  const payments = await stripe.invoicePayments.list({
    invoice: invoice.id,
    status: "paid",
    expand: ["data.payment.payment_intent.latest_charge"]
  });
  for (const { payment, amount_paid } of payments.data) {
    const intent = payment.payment_intent;
    if (!intent || typeof intent === "string" || intent.status !== "succeeded" ||
        (amount_paid ?? 0) < plan.amountCents) continue;
    const charge = intent.latest_charge;
    if (!charge || typeof charge === "string" || !charge.paid || !charge.captured ||
        typeof charge.refunded !== "boolean" || typeof charge.disputed !== "boolean") continue;
    if (charge.refunded) return { paymentVerified: false, accessIssue: "refunded" };
    if (!await disputesResolved(stripe, charge)) {
      return { paymentVerified: false, accessIssue: "disputed" };
    }
    return { paymentVerified: true };
  }
  return unverified;
}

export async function reconcile(billing: Billing, event: Stripe.Event) {
  if (event.account || event.livemode !== (billing.mode === "live")) return;
  const ref = await reference(billing.stripe, event);
  if (!ref?.id || !ref.metadata) return;
  const { userId, profileId, attemptId } = ref.metadata;
  if (!userId || !profileId || !attemptId) return;

  const item = await getMembership(userId, profileId);
  if (!item || item.mode !== billing.mode || item.attemptId !== attemptId ||
      item.recentEvents?.includes(event.id) || (item.subscriptionId && item.subscriptionId !== ref.id) ||
      item.status === "canceled" || item.status === "incomplete_expired") {
    return;
  }
  if (event.type === "checkout.session.completed" &&
      (event.data.object.id !== item.sessionId || idOf(event.data.object.customer) !== item.customerId)) return;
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
  const { paymentVerified, accessIssue } = await verifyPayment(billing.stripe, item, subscription);

  // A concurrent reconciliation must retry from the latest revision. An older
  // read cannot resurrect access after cancellation or replace a new attempt.
  await saveMembership({
    ...item,
    subscriptionId: subscription.id,
    status: subscription.status,
    currentPeriodEnd,
    cancelAtPeriodEnd: subscription.cancel_at_period_end || (!!cancellation && cancellation <= end),
    paymentVerified,
    accessIssue,
    recentEvents: [event.id, ...(item.recentEvents ?? []).slice(0, 7)]
  }, item);
}
