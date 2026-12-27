import type Stripe from "stripe";
import { getMembership, saveMembership, type Membership } from "./memberships.js";
import { type Billing, plan } from "./stripe-config.js";

const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === "string" ? value : value?.id;

type Reference = {
  id?: string;
  metadata: Stripe.Metadata | null;
  invoice?: Stripe.Invoice;
};

function invoiceReference(invoice: Stripe.Invoice) {
  const details = invoice.parent?.subscription_details;
  if (!details) return;
  return { id: idOf(details.subscription), metadata: details.metadata, invoice };
}

async function paymentReference(
  stripe: Stripe, invoice: Stripe.InvoicePayment["invoice"] | undefined
) {
  if (!invoice) return;
  const value = typeof invoice === "string" ? await stripe.invoices.retrieve(invoice) : invoice;
  if (!value.deleted) return invoiceReference(value);
}

/** Resolve the purchase before reading current Stripe state. Events may arrive out of order. */
async function reference(stripe: Stripe, event: Stripe.Event): Promise<Reference | undefined> {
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
      // Refund/dispute notifications can beat the reverse invoice lookup.
      // A standalone charge may never have an invoice. Bound those retries.
      if (!payments.data.length && event.created > Date.now() / 1000 - 3600) {
        throw new Error("Stripe charge invoice lookup pending.");
      }
      return paymentReference(stripe, payments.data[0]?.invoice);
    }
  }
}

type PaymentCheck = {
  paymentVerified: boolean;
  accessIssue?: Membership["accessIssue"];
  issueChargeId?: string;
  retry?: boolean;
};
const unverified: PaymentCheck = { paymentVerified: false };
const pending: PaymentCheck = { paymentVerified: false, retry: true };

async function checkCharge(
  stripe: Stripe, charge: Stripe.Charge, item: Membership, event: Stripe.Event
): Promise<PaymentCheck> {
  const priorIssue = item.issueChargeId === charge.id ? item.accessIssue : undefined;
  if (charge.refunded || priorIssue === "refunded" ||
      (event.type === "charge.refunded" && event.data.object.id === charge.id &&
        event.data.object.refunded)) {
    // A late, pre-refund snapshot of this charge must not restore access.
    // The next paid renewal will have a different charge ID.
    return { paymentVerified: false, accessIssue: "refunded", issueChargeId: charge.id };
  }
  const reported = event.type === "charge.dispute.created" ||
      event.type === "charge.dispute.updated" || event.type === "charge.dispute.closed"
    ? event.data.object : undefined;
  const dispute = idOf(reported?.charge) === charge.id ? reported : undefined;
  if (!charge.disputed && !dispute && priorIssue !== "disputed") return { paymentVerified: true };
  // The charge flag alone does not prove how the case ended. Only restore
  // access if Stripe confirms every dispute is closed in the seller's favor.
  const disputes = await stripe.disputes.list({ charge: charge.id, limit: 10 });
  const observed = dispute && disputes.data.find(entry => entry.id === dispute.id);
  const retry = disputes.data.length === 0 || (!!dispute && (!observed ||
    (event.type === "charge.dispute.closed" && observed.status !== dispute.status)));
  const resolved = !retry && !disputes.has_more && disputes.data.every(entry =>
    idOf(entry.charge) === charge.id &&
    ["won", "warning_closed", "prevented"].includes(entry.status)
  );
  return resolved ? { paymentVerified: true } :
    { paymentVerified: false, accessIssue: "disputed", issueChargeId: charge.id, retry };
}

async function verifyPayment(
  stripe: Stripe,
  item: Membership,
  subscription: Stripe.Subscription,
  event: Stripe.Event,
  triggerInvoice?: Stripe.Invoice
): Promise<PaymentCheck> {
  if (subscription.status === "paused" ||
      (subscription.status === "active" && subscription.pause_collection)) {
    return { paymentVerified: false, accessIssue: "paused" };
  }
  const [line] = subscription.items.data;
  const invoice = subscription.latest_invoice;
  const paidNotice = event.type === "invoice.paid" || event.type === "invoice_payment.paid" ||
    (event.type === "checkout.session.completed" && event.data.object.payment_status === "paid" &&
      (!item.subscriptionId || item.status === "incomplete"));
  if (paidNotice && ["active", "past_due", "incomplete"].includes(subscription.status)) {
    // Do not consume the only positive signal while subscription reads lag.
    if (!invoice || typeof invoice === "string") return pending;
    if ((!triggerInvoice || triggerInvoice.id === invoice.id) &&
        (invoice.status !== "paid" || subscription.status !== "active")) return pending;
    if (triggerInvoice && line &&
        triggerInvoice.lines.data.some(entry =>
          entry.parent?.subscription_item_details?.subscription_item === line.id &&
          entry.period.start >= line.current_period_end
        )) {
      // Leave the already-paid period intact until Stripe shows the renewal.
      throw new Error("Stripe renewal is ahead of the subscription.");
    }
  }
  if (subscription.status !== "active" ||
      subscription.items.data.length !== 1 || line.price.id !== item.priceId ||
      !Number.isSafeInteger(line.current_period_start) || !Number.isSafeInteger(line.current_period_end) ||
      line.current_period_start <= 0 || line.current_period_start >= line.current_period_end ||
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
  for (const allocation of payments.data) {
    const intent = allocation.payment.payment_intent;
    if (idOf(allocation.invoice) !== invoice.id || allocation.status !== "paid" ||
        allocation.currency !== plan.currency || (allocation.amount_paid ?? 0) < plan.amountCents) continue;
    if (!intent || typeof intent === "string" || intent.status !== "succeeded" ||
        idOf(intent.customer) !== item.customerId) continue;
    const charge = intent.latest_charge;
    if (!charge || typeof charge === "string" || !charge.paid || !charge.captured ||
        idOf(charge.payment_intent) !== intent.id || charge.currency !== plan.currency ||
        !(charge.amount_captured >= plan.amountCents) ||
        typeof charge.refunded !== "boolean" || typeof charge.disputed !== "boolean") continue;
    return checkCharge(stripe, charge, item, event);
  }
  // The paid invoice can appear before its payment or expanded charge.
  return pending;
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
  // Deletion is terminal. A lagging read must not re-open a canceled subscription.
  const subscription = event.type === "customer.subscription.deleted" &&
      event.data.object.status === "canceled" ? event.data.object :
    await billing.stripe.subscriptions.retrieve(ref.id, { expand: ["latest_invoice"] });
  if (subscription.livemode !== event.livemode ||
      idOf(subscription.customer) !== item.customerId ||
      subscription.metadata.attemptId !== item.attemptId ||
      subscription.metadata.userId !== item.userId ||
      subscription.metadata.profileId !== item.profileId) {
    throw new Error("Stripe subscription identity mismatch.");
  }
  const start = subscription.items.data[0]?.current_period_start;
  const end = subscription.items.data[0]?.current_period_end;
  if (subscription.status !== "canceled" && item.currentPeriodStart && start < item.currentPeriodStart) {
    // Even a successful conditional write could regress a period if the
    // provider's read replica lags a renewal that was already committed.
    throw new Error("Stripe subscription period regressed.");
  }
  const cancellation = subscription.cancel_at;
  const currentPeriodEnd = end && cancellation ? Math.min(end, cancellation) : end;
  const check = await verifyPayment(billing.stripe, item, subscription, event, ref.invoice);

  // A concurrent reconciliation must retry from the latest revision. An older
  // read cannot resurrect access after cancellation or replace a new attempt.
  await saveMembership({
    ...item,
    subscriptionId: subscription.id,
    status: subscription.status,
    currentPeriodStart: start,
    currentPeriodEnd,
    cancelAtPeriodEnd: subscription.cancel_at_period_end || (!!cancellation && cancellation <= end),
    paymentVerified: check.paymentVerified,
    accessIssue: check.accessIssue ?? (check.retry ? item.accessIssue : undefined),
    issueChargeId: check.issueChargeId ?? (check.retry ? item.issueChargeId : undefined),
    recentEvents: check.retry ? item.recentEvents :
      [event.id, ...(item.recentEvents ?? []).slice(0, 7)]
  }, item);
  // Persist the denial first, then ask Stripe to redeliver this exact event.
  if (check.retry) throw new Error("Stripe payment details are not yet consistent.");
}
