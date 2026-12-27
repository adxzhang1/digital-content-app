import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { json } from "../lib/http.js";
import { loadBilling } from "../lib/stripe-config.js";
import { reconcile } from "../lib/stripe-reconciliation.js";

export async function handler(
  event: APIGatewayProxyEventV2
): Promise<APIGatewayProxyStructuredResultV2> {
  const signature = event.headers["stripe-signature"] ?? event.headers["Stripe-Signature"];
  if (!signature || !event.body) return json(400, { code: "MISSING_SIGNATURE" });
  try {
    const billing = await loadBilling();
    if (!billing) return json(503, { code: "BILLING_DISABLED" });
    const raw = event.isBase64Encoded ? Buffer.from(event.body, "base64") : event.body;
    let verified;
    try {
      verified = billing.stripe.webhooks.constructEvent(raw, signature, billing.webhookSecret);
    } catch {
      return json(400, { code: "INVALID_SIGNATURE" });
    }
    await reconcile(billing, verified);
    return json(200, { received: true });
  } catch (error) {
    console.error("Membership reconciliation failed", event.requestContext.requestId,
      error instanceof Error ? error.name : "Unknown");
    return json(503, { code: "RECONCILIATION_FAILED" });
  }
}
