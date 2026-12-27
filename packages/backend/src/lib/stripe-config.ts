import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import Stripe from "stripe";
import { z } from "zod";
import { billingMode } from "./entitlements.js";
import { requireEnv } from "./env.js";

export const plan = { amountCents: 500, currency: "usd" } as const;

const parameters = new SSMClient({});
const configSchema = z.object({
  secretKey: z.string().min(16),
  webhookSecret: z.string().startsWith("whsec_").min(16),
  origin: z.url().refine(value => {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value;
  }),
  platformFeePercent: z.number().min(0).max(100),
  // Pause new Checkouts while continuing to reconcile and service subscribers.
  acceptingNewMemberships: z.boolean().default(true),
  automaticTax: z.boolean()
}).strict();

async function fromParameter(mode: "test" | "live") {
  const response = await parameters.send(new GetParameterCommand({
    Name: requireEnv("STRIPE_CONFIG_PARAMETER_NAME"),
    WithDecryption: true
  }));
  const { secretKey, ...settings } = configSchema.parse(
    JSON.parse(response.Parameter?.Value ?? "{}")
  );
  if (!secretKey.startsWith(`sk_${mode}_`)) {
    throw new Error("Stripe mode mismatch.");
  }
  return {
    ...settings,
    mode,
    // Several Stripe requests can run sequentially in one 20s invocation.
    // Browser retries reuse the reservation and failed webhook deliveries retry.
    stripe: new Stripe(secretKey, { maxNetworkRetries: 0, timeout: 3_500 })
  };
}

export type Billing = Awaited<ReturnType<typeof fromParameter>>;
let cache: { expiresAt: number; value: Billing } | undefined;

/** Short-lived caching permits rotation without redeploying the functions. */
export async function loadBilling(): Promise<Billing | null> {
  const mode = billingMode();
  if (!mode) return null;
  if (cache && cache.expiresAt > Date.now() && cache.value.mode === mode) {
    return cache.value;
  }
  const value = await fromParameter(mode);
  cache = { expiresAt: Date.now() + 60_000, value };
  return value;
}
