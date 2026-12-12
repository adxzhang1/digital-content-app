# Digital Content App

TypeScript monorepo with a Next.js frontend, AWS Lambda backend, and CDK infrastructure.

- `apps/web`: frontend.
- `packages/backend`: API handlers. See the [backend docs](packages/backend/README.md) for the data model.
- `infra`: AWS infrastructure.

## Local Development

Requires Node.js 22 or later.

Copy `apps/web/.env.example` to `apps/web/.env.local` and fill in the API URL and Firebase configuration.

```sh
npm install
npm run dev
```

Open http://localhost:3000. Sign in or create an account at `/auth`.

## Creator membership demo

Sign in and choose **Support** from another creator’s profile or from Following. The demo uses a $5 USD monthly plan. Choose the approval or decline card and select **Simulate payment**. Open **Subscriptions** to see initial checkouts, cancel at the end of a billing period, or resume before the end date.

The simulator in `apps/web/src/features/billing/demo-billing.ts` uses account-scoped local storage. It calculates renewal dates without creating recurring transactions. Clearing site data removes the demo history. Free subscriptions and access to posts are independent of the demo.

There are no Stripe credentials, SDK calls, webhooks, charges or payouts. For a future Stripe integration, replace the browser simulator with authenticated server-created Checkout sessions, server-managed subscription changes and verified webhook updates. Never use demo records to grant paid access.

## Checks

```sh
npm run lint
npm run typecheck
npm run build
```

## Deploy

Configure AWS credentials for the target account and region. The CDK app deploys `DigitalContentApp-dev`. Create these SSM parameters under `/digital-content/dev/` before deploying.

- `firebase-service-account`: service account JSON (`SecureString`).
- `media-signing-public-key`: public key (`String`).
- `media-signing-private-key`: private key (`SecureString`).

```sh
npm run deploy
```

The post API signs one CloudFront policy for each video's HLS folder. The manifest Lambda copies the signature onto playlist and segment links, which share the initial playback URL's expiration.

Set `NEXT_PUBLIC_API_URL` in `apps/web/.env.local` to the stack's `ApiUrl` output.
