import { recordIdPattern } from "@digital-content/core/ids";
export type BillingConfig = {
  enabled: boolean;
  acceptingNewMemberships?: boolean;
  mode: "live" | "test" | null;
  amountCents: number;
  currency: "usd";
  portalAvailable: boolean;
};

export type MembershipPlan = Pick<BillingConfig, "amountCents" | "currency"> & {
  mode: "live" | "test";
};

export type Membership = {
  profileId: string;
  username: string;
  displayName: string;
  active: boolean;
  status: string;
  accessIssue?: "disputed" | "refunded" | "paused";
  currentPeriodEnd: number | null;
  cancelAtPeriodEnd: boolean;
};

export type MembershipsResponse = BillingConfig & {
  creatorStatus: "disabled" | "unlinked" | "pending" | "ready" | "unavailable";
  platformFeePercent: number | null;
  memberships: Membership[];
  nextCursor?: string;
};

export type Offer = BillingConfig & {
  available: boolean;
  membership: Membership | null;
};

/** Redirects only select what to look up. Access comes from the API. */
export function checkoutStatus(data: MembershipsResponse, profileId?: string) {
  if (!data.enabled || !profileId || !recordIdPattern.test(profileId)) {
    return null;
  }
  const match = data.memberships.find(item => item.profileId === profileId);
  if (match?.active) return "confirmed";
  if (match?.accessIssue) return "inactive";
  if (!match || ["pending", "incomplete", "active"].includes(match.status)) {
    return "waiting";
  }
  return "inactive";
}

export function monthlyPrice(config: Pick<BillingConfig, "amountCents" | "currency">) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: config.currency,
    minimumFractionDigits: config.amountCents % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(config.amountCents / 100);
}

export function membershipPrompt(plan: MembershipPlan | null | undefined) {
  if (plan === null) return "Paid memberships aren’t available right now.";
  if (!plan) return "Sign in to check membership availability.";
  const mode = plan.mode === "test" ? "Test mode · " : "";
  return `${mode}${monthlyPrice(plan)} USD per month before tax. Sign in to check availability.`;
}

export function membershipLabel(membership: Membership) {
  if (membership.active) {
    if (!membership.currentPeriodEnd) return "Active";
    const end = new Intl.DateTimeFormat("en-US", {
      dateStyle: "medium",
    }).format(membership.currentPeriodEnd * 1000);
    return (membership.cancelAtPeriodEnd ? "Ends " : "Renews ") + end;
  }
  if (membership.accessIssue === "refunded") return "Payment refunded";
  if (membership.accessIssue === "disputed") return "Payment disputed";
  if (membership.accessIssue === "paused") return "Payments paused";
  switch (membership.status) {
    case "canceled":
    case "incomplete_expired":
      return "Ended";
    case "past_due":
    case "unpaid":
      return "Payment required";
    case "incomplete":
    case "pending":
      return "Awaiting payment";
    case "active":
      return "Access pending";
    default:
      return "Inactive";
  }
}

// Never suggest another subscription while a payment may be outstanding.
export function canJoin(offer: Offer) {
  const membership = offer.membership;
  return offer.enabled && offer.acceptingNewMemberships !== false && offer.available && (
    !membership ||
    (!membership.active && ["incomplete_expired", "canceled"].includes(membership.status))
  );
}

export function needsBillingReview(membership: Membership) {
  return !membership.active &&
    !["canceled", "incomplete_expired"].includes(membership.status) &&
    (membership.status === "active" || !!membership.accessIssue);
}

const stripeHosts = {
  checkout: ["checkout.stripe.com"],
  portal: ["billing.stripe.com"],
  connect: ["connect.stripe.com", "dashboard.stripe.com"],
};

export type BillingAction = keyof typeof stripeHosts;

export function stripeDestination(action: BillingAction, destination: unknown) {
  if (typeof destination === "string" && URL.canParse(destination)) {
    const url = new URL(destination);
    if (
      url.protocol === "https:" &&
      !url.port &&
      !url.username &&
      !url.password &&
      stripeHosts[action].includes(url.hostname)
    ) {
      return url.href;
    }
  }
  throw new Error("Could not open Stripe. Please try again later.");
}
