import { recordIdPattern } from "@digital-content/core/ids";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { z } from "zod";
import {
  authErrorResponse, requireOnboardedUser, requireVerifiedCreator, type OnboardedUser
} from "../lib/auth.js";
import { connectCreator, getCustomer, getSeller } from "../lib/billing-accounts.js";
import { startCheckout } from "../lib/checkout.js";
import { plan } from "../lib/entitlements.js";
import { requireEnv } from "../lib/env.js";
import { json, parseJsonBody } from "../lib/http.js";
import { getMembership, listMemberships, membershipSummary } from "../lib/memberships.js";
import { getProfileById } from "../lib/profiles.js";
import { type Billing, loadBilling } from "../lib/stripe-config.js";

const profileIdSchema = z.string().regex(recordIdPattern);
const target = z.object({ profileId: profileIdSchema }).strict();
const pageOptions = z.object({
  cursor: profileIdSchema.optional(),
  include: profileIdSchema.optional()
});
const invalidTarget = () => json(400, {
  code: "INVALID_CREATOR", message: "Choose a valid creator."
});

const profile = (profileId: string) => getProfileById(requireEnv("PROFILES_TABLE_NAME"), profileId);

async function activeViewer(viewer: OnboardedUser) {
  return (await profile(viewer.profileId))?.userId === viewer.userId;
}

async function creatorReadiness(billing: Billing, viewer: OnboardedUser) {
  try {
    if (!await activeViewer(viewer)) return "unavailable";
    const seller = await getSeller(billing, viewer.profileId, "pending");
    return !seller ? "unlinked" : seller.ready ? "ready" : "pending";
  } catch (error) {
    // A creator whose payout account is unavailable still needs to manage
    // their purchases and cancel renewals as a viewer.
    console.warn("Connect status unavailable", error instanceof Error ? error.name : "Unknown");
    return "unavailable";
  }
}

async function acceptingMembers(billing: Billing, viewer: OnboardedUser, profileId: string) {
  if (!billing.acceptingNewMemberships || viewer.profileId === profileId) return false;
  const [eligible, creator] = await Promise.all([activeViewer(viewer), profile(profileId)]);
  if (!eligible || !creator || creator.userId === viewer.userId) return false;
  return !!(await getSeller(billing, profileId))?.ready;
}

async function route(event: APIGatewayProxyEventV2) {
  const viewer = event.routeKey === "POST /billing/connect"
    ? requireVerifiedCreator(event)
    : requireOnboardedUser(event);
  const billing = await loadBilling();
  const config = {
    ...plan, enabled: !!billing, mode: billing?.mode ?? null,
    acceptingNewMemberships: billing?.acceptingNewMemberships ?? false
  };

  if (event.routeKey === "GET /me/memberships") {
    const page = pageOptions.safeParse(event.queryStringParameters ?? {});
    if (!page.success) return json(400, {
      code: "INVALID_QUERY", message: "Invalid membership list options."
    });
    const [customer, creatorStatus, list] = billing ? await Promise.all([
      getCustomer(viewer.userId),
      creatorReadiness(billing, viewer),
      listMemberships(viewer.userId, page.data)
    ]) : [null, "disabled", { memberships: [] }];
    return json(200, {
      ...config,
      portalAvailable: !!customer,
      creatorStatus,
      platformFeePercent: billing?.platformFeePercent ?? null,
      ...list
    });
  }

  if (event.routeKey === "GET /billing/creators/{profileId}") {
    const parsed = target.safeParse(event.pathParameters);
    if (!parsed.success) return invalidTarget();
    const { profileId } = parsed.data;
    const [customer, available, membership] = billing ? await Promise.all([
      getCustomer(viewer.userId),
      acceptingMembers(billing, viewer, profileId),
      getMembership(viewer.userId, profileId)
    ]) : [null, false, null];
    return json(200, {
      ...config,
      portalAvailable: !!customer,
      available,
      membership: membership?.subscriptionId ? membershipSummary(membership) : null
    });
  }

  if (!billing) return json(503, {
    code: "BILLING_DISABLED", message: "Paid memberships are unavailable."
  });

  // Existing customers must still be able to cancel through the portal.
  if (event.routeKey === "POST /billing/connect" || event.routeKey === "POST /billing/checkout") {
    if (!await activeViewer(viewer)) return json(403, {
      code: "PROFILE_UNAVAILABLE", message: "This account cannot set up payments."
    });
  }

  switch (event.routeKey) {
    case "POST /billing/connect": {
      const { url } = await connectCreator(billing, viewer.profileId);
      return json(200, { url });
    }
    case "POST /billing/portal": {
      const customer = await getCustomer(viewer.userId);
      if (!customer) return json(404, {
        code: "NO_CUSTOMER", message: "There is no billing account yet."
      });
      const { url } = await billing.stripe.billingPortal.sessions.create({
        customer,
        return_url: `${billing.origin}/me/subscriptions/`
      });
      return json(200, { url });
    }
    case "POST /billing/checkout": {
      let body;
      try {
        body = parseJsonBody(event);
      } catch {
        return invalidTarget();
      }
      const parsed = target.safeParse(body);
      if (!parsed.success || viewer.profileId === parsed.data.profileId) return invalidTarget();
      return startCheckout(billing, viewer.userId, parsed.data.profileId);
    }
    default:
      return json(404, { code: "UNKNOWN_ROUTE", message: "Route not found." });
  }
}

export async function handler(
  event: APIGatewayProxyEventV2
): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    return await route(event);
  } catch (error) {
    const denied = authErrorResponse(error);
    if (denied) return denied;
    if (error instanceof ConditionalCheckFailedException) return json(409, {
      code: "BILLING_CHANGED", message: "Billing changed. Refresh and try again."
    });
    // Do not log tokens, hosted session URLs, payment details or SSM values.
    console.error("Billing unavailable", event.routeKey, event.requestContext.requestId,
      error instanceof Error ? error.name : "Unknown");
    return json(503, {
      code: "BILLING_UNAVAILABLE", message: "Could not reach billing. Please try again."
    });
  }
}
