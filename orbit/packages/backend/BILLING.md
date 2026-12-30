# Paid memberships

Billing defaults to **disabled**. Free follows remain available. Without a mode the API cannot initiate a payment, grant member access or publish new members-only posts. The browser never handles card data or writes entitlements.

The plan is USD 5 per creator per month. Stripe Checkout creates a platform subscription with destination charges to that creator's Connect Express account. The platform fee percentage and tax setting are explicit operator decisions. The platform bears fees, refunds and chargeback risk under this model. See [Connect subscriptions](https://docs.stripe.com/connect/subscriptions) and [Stripe Tax for platforms](https://docs.stripe.com/tax/connect).

Member post summaries and details include a public `membershipPlan` to show the platform price before sign-in. A disabled stage returns `null`. The price comes from the same server constant used for Checkout. It exposes no seller or customer identifiers and requires no extra reads. The signed-in offer and Checkout independently verify availability, including sales pauses and creator eligibility.

## Activating a sandbox

1. Use a Stripe sandbox with Connect and hosted Express onboarding enabled. Enable card payments and transfers. Configure the customer portal to support payment method changes and cancellation at period end. Disable product switching, quantity changes and promotions. Use Stripe's default hosted domains.
2. Deploy the development stack with billing disabled first. Record the HTTPS web origin and API URL. Add a **platform** snapshot webhook destination for `POST {ApiUrl}/billing/webhook`. Match the installed Stripe SDK's API version, currently `2026-12-16.endive`. Select the events listed below.
3. In AWS Systems Manager Parameter Store, create the SecureString `/digital-content/dev/stripe-config` with JSON in the format below. The placeholders are illustrative. Use the web origin without a trailing slash. Store credentials only in the secure parameter, outside source control, shell history and public environment variables.
4. Include `-c stage=dev -c stripe=test` on every CDK deployment for that environment. Without the Stripe context, billing turns off. Turning off the API does **not** stop Stripe from renewing subscriptions already created.
5. Run through onboarding with a test creator, then publish a members-only post. Use a different test account to verify that a free follow leaves the media locked. Complete hosted Checkout with a [Stripe test card](https://docs.stripe.com/testing), confirm a successful webhook delivery and check access again. Verify canceled and declined checkouts, the customer portal, end-of-period cancellation, renewal failure, a full refund and replaying an older event. Inspect the destination transfer, fees, currency, tax and returned URLs before live use.

```json
{
  "secretKey": "sk_test_REPLACE",
  "webhookSecret": "whsec_REPLACE",
  "origin": "https://app.example.org",
  "platformFeePercent": 10,
  "acceptingNewMemberships": true,
  "automaticTax": false
}
```

The example fee and tax settings are for sandbox exercises. Production requires reviewed pricing, tax and refund policies. Account and webhook secrets reload after up to one minute.

## Pausing new sales

Keep the billing deployment mode and credentials in place while any subscriptions remain open. To pause new sales, set `acceptingNewMemberships` to `false` in the same SecureString. This optional setting defaults to `true` when Stripe is configured. Allow up to one minute for cached settings to refresh. The app then stops offering and issuing Checkout links. Existing membership access, webhook reconciliation, payouts and the cancellation portal continue to work.

A sales pause or a profile suspension cannot invalidate a hosted link that Stripe already issued. Expire open Checkout sessions in Stripe if they must no longer accept payments. Review existing renewals, transfers, refunds and customer notices separately. A suspended creator cannot request new Connect links, and suspended profiles cannot request new Checkout links. Account owners retain the ability to cancel purchases while signed in. Removing billing credentials also removes their portal access.

## Webhook and authorization

Subscribe to these platform events.

- `checkout.session.completed`
- `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused` and `customer.subscription.resumed`
- `invoice.paid`, `invoice_payment.paid`, `invoice.payment_failed`, `invoice.payment_action_required`, `invoice.voided` and `invoice.marked_uncollectible`
- `charge.refunded`, `charge.dispute.created`, `charge.dispute.updated` and `charge.dispute.closed`

All routes except the webhook require the Firebase authorizer and a completed profile. Connect and media upload grants additionally require a verified email in the current Firebase token.

| Route | Purpose |
| --- | --- |
| GET /me/memberships | List my memberships, platform fee and creator onboarding status |
| GET /billing/creators/{profileId} | Check creator availability and my current membership |
| POST /billing/connect | Return a hosted onboarding or Express dashboard link for my profile |
| POST /billing/checkout | Accept only a profile ID and create or reuse that creator's hosted Checkout session |
| POST /billing/portal | Return a portal session for my customer ID |
| POST /billing/webhook | Verify the raw payload, retrieve current state and reconcile access |

Membership lists read at most 60 records per page. Continue with `?cursor=<nextCursor>` even if a page is empty after pending attempts are filtered out. On a Checkout return, pass `include=<profileId>` on each request to pin that membership to the first page.

The SubscriptionsTable stores `USER#id / CUSTOMER#mode`, `PROFILE#id / CONNECT#mode` and `USER#id / MEMBERSHIP#mode#profileId` separately from free follows. Each purchase starts with a conditional reservation. The attempt ID is both the Stripe idempotency key suffix and a binding in Checkout and subscription metadata. The API decides the price, payer, destination, fee and return URLs. An uncertain request retries the original terms. A repeat visit reopens the existing session until Stripe confirms expiry. Creator readiness is cached for at most one hour and checked with Stripe on each checkout.

Only a [signed webhook](https://docs.stripe.com/webhooks/signature) can activate a reservation. Reconciliation reads current Stripe data and checks the attempt, customer, recipient, price, subscription status and paid invoice. Every read rechecks mode, payment verification and expiry. Already-issued signed media links can remain valid until they expire.

| Situation | Access decision |
| --- | --- |
| Initial charge or renewal | Require a captured card payment allocated to the correct invoice, currency and buyer, with a line covering the subscription item and period. Access starts at the period boundary. An old invoice cannot extend access. |
| Early renewal | Keep the earlier paid period until its original deadline or cancellation. Switch to the next payment at its own start time without another webhook. Refunds or disputes affect only the corresponding charge. |
| Failed renewal or paused collection | Deny access until Stripe confirms an active, paid period again. Use the portal to update payment details. |
| Future cancellation | Keep access through the earlier of cancellation and paid period end. A canceled or expired subscription cannot reactivate via a stale event. |
| Full refund | Withdraw access for that charge. A later paid renewal has its own charge. A partial refund alone leaves access unchanged. Refunds do not themselves stop future renewals. |
| Dispute on the current charge | Withdraw access while pending or lost. Restore after Stripe confirms all disputes on that charge were won, prevented or closed warnings and the period is still paid. |

Concurrent webhook writes use conditional revisions. A conflict returns 503 for Stripe to retry. Each membership remembers eight recent event IDs. Older deliveries trigger a fresh check of current Stripe state. Monitor Stripe deliveries and Lambda errors. Correct configuration failures and resend affected failed events from Stripe. Never fix a failing callback by issuing an entitlement manually. Refund handling and transfer reversals remain operator actions. Review disputes and cancel affected subscriptions if future renewal is inappropriate.

Each membership stores the latest subscription item dates and captured charge ID. If the next month has been confirmed in advance, the same row also holds at most one earlier period with its own charge ID. The access check evaluates the dates on every read. A gap between two periods stays locked. Cancellation and collection pauses apply across both periods. The API omits the internal charge identifiers and payment records. Older sandbox records without a captured charge ID can still grant their original period but cannot be carried into an early renewal. Replay a current signed payment event in the sandbox before testing rollover with an older subscription.

For a signed full refund or dispute tied to a known charge, the handler conditionally holds that charge before retrieving the latest subscription. This denies access for the affected period even if the provider read fails. The event remains retryable until reconciliation finishes. A dispute win requires a fresh check of all disputes for that charge.

When a paid invoice lacks a verifiable payment or a reported dispute cannot yet be confirmed, the handler saves a denial and returns 503. It leaves the event eligible for retry. If a renewal is ahead of the subscription read or an older period would replace a newer one, it preserves the stored period and requests redelivery. Invoices without Orbit purchase metadata are ignored. A charge with no invoice association may be unrelated, so the handler requests retries only during the first hour after the event. Investigate persistent lookup failures in Stripe. Until the invoice can be identified, an existing entitlement can survive to its recorded expiry.

## Before live use

Obtain [Stripe approval for a content creation platform](https://stripe.com/legal/restricted-businesses). Stripe prohibits sales of adult content. Implement and operate content review, creator eligibility, customer support, dispute and tax processes before enabling live charges.

Production uses separate live Stripe credentials and a separate webhook destination. Configure `/digital-content/prod/stripe-config` using the live secret and production HTTPS origin, then deploy with `-c stage=prod -c stripe=live`. Never mix sandbox and live credentials or users. Test and live membership records use different keys.

Run local mocked tests without any Stripe or AWS calls from the repository root.

```sh
node --import tsx --test orbit/packages/backend/src/handlers/billing.test.ts
node --test orbit/apps/web/tests/billing.test.mjs
```

These tests use the installed SDK to sign and verify synthetic events. They simulate DynamoDB and provider responses, including adjacent periods, conflicting webhook revisions, stale refunds and delayed dispute updates. They cannot verify live Connect eligibility, portal settings, account permissions or provider delivery timing. Complete the sandbox checklist before enabling charges.
