# Orbit

A mobile-first web app for independent creators to publish photo sets and short videos, build a following and offer exclusive posts.

[Development site](https://d35094fq173bqe.cloudfront.net/) · [Personal Orbits](https://d35094fq173bqe.cloudfront.net/orbits/) · [Original video](https://d35094fq173bqe.cloudfront.net/?post=orbit-motion) · [Creator Studio](https://d35094fq173bqe.cloudfront.net/me/) · [Guidelines](https://d35094fq173bqe.cloudfront.net/about/)

The development site uses the existing AWS and Firebase development environment. Uploads, follows and comments on real accounts persist. **Billing is disabled.** Orbit Originals are fictional starter galleries with separate browser-local reactions, follows, notes and saves.

## Product

- Spotlight pairs framed artwork with a creator byline, caption and post actions. The book icon opens a numbered contents index. Jump to any loaded post, swipe through a photo set, or choose an upcoming post on desktop.
- Build private Orbits of up to eight creators each. Remix starter collections, add someone from a profile or post menu, and import a guest selection into your account by choice. A custom feed respects the audience on every post.
- Search creator handles in Explore, follow for free, revisit saved work as a grid or list, and see recent follows, likes and comments in Activity.
- Get help in the [private inbox](https://d35094fq173bqe.cloudfront.net/help/), appeal a decision or request account closure for manual review. The dev inbox has no assigned staff or response guarantee. A request leaves billing and account data unchanged.
- Use Creator Studio to edit a public profile, prepare drafts, reorder photos, choose a post audience, recover interrupted uploads, check processing, update captions and remove posts. Studio Insights compares the current like and comment counts on up to 100 published posts.
- For follower and member posts, creators can review an optional public preview of up to 100 characters before publishing. This line appears in discovery, search and galleries while the photo, video and private caption stay locked. Fans can report a visible preview independently of access to the underlying work.
- Approved reviewers can open **More → Moderation** to inspect individual reports, take action, and review decisions. An operator must [grant access](orbit/packages/backend/MODERATOR-ACCESS.md) first.
- The API checks public, followers-only and members-only access before returning captions, signing media or allowing interaction. Older posts without an audience stay restricted to signed-in viewers with completed profiles and are excluded from discovery.
- Stripe Connect, hosted Checkout and the customer portal support a USD 5 monthly plan per creator when configured. Only the server can grant membership. A free follow never grants members-only access.

## Repository layout

[orbit/](orbit/) contains the web app, shared and backend packages, infrastructure, end-to-end tests and scripts. Run npm commands from the repository root. Keep local service credentials in the ignored `secrets/` directory outside `orbit/`.

## Run locally

Use Node 22 or newer and npm 11. From the repository root, run `npm ci`. For a new checkout, copy `orbit/apps/web/.env.example` to `orbit/apps/web/.env.local` and set the deployed API URL and matching public Firebase web app settings. Enable email/password sign-in in that Firebase project. Keep service accounts and private keys out of the web workspace.

```sh
npm run dev
```

Open [localhost](http://localhost:3000/). The web app calls the configured backend directly. Use a development stage and test accounts. Verification is required for media upload grants and creator payout setup.

## Verify a release

```sh
npm run lint
npm run typecheck
npm test
npm test -w @digital-content/infra
npm run build
npm run test:e2e
npm run test:export
```

The two browser runs exercise the same Playwright scenarios against Next development mode and the static release respectively. Both use installed Chrome with local fixtures for accounts, billing and media. Unhandled remote HTTP requests are blocked. The infrastructure suite synthesizes a template, then checks configuration, routing and deployment safeguards. See the [web guide](orbit/apps/web/README.md) for previews and mobile checks.

The [opt-in dev acceptance check](orbit/packages/backend/ACCEPTANCE.md) exercises AWS and Firebase with two temporary accounts and one small photo. Append `--check-web` after `--run-dev` to include hosted Chrome sign-in, preview, private photo delivery, Help and sign-out. These checks incur normal service charges.

## Architecture and operations

### Where code belongs

- [Web](orbit/apps/web/src) owns screens and browser state. Next routes in `app` compose `features`. Each feature keeps its API calls and response handling next to the UI that uses them. Shared controls live in `ui`. Browser utilities in `lib` handle JSON requests, direct uploads and session storage.
- [Core](orbit/packages/core) contains dependency-free rules and types used by more than one workspace. Import a specific module such as `@digital-content/core/posts`. Keep UI labels, credentials, storage and SDKs in the workspace that uses them.
- [Backend](orbit/packages/backend/src) owns validation, authorization, persistence and media processing. Lambda entry points in `handlers` and operator tools in `ops` call `lib`. A route checks access before reading private data or signing media.
- [Infrastructure](orbit/infra/lib) defines AWS resources and permissions. CDK bundles the handler entry files. The [local preview](orbit/scripts/serve-export.mjs) and iOS fixtures run the same CloudFront routing function as the deployed site.

Keep a rule local until another component needs the same behavior. Run `npm run test:boundaries` to check import direction. It also runs as part of `npm test`.

### Operations guides

| Area | Implementation |
| --- | --- |
| [Web](orbit/apps/web/README.md) | Next.js static export in a private S3 bucket behind CloudFront. Firebase sessions and TanStack Query in the browser. |
| [API and media](orbit/packages/backend/README.md) | API Gateway HTTP API, Lambda, on-demand DynamoDB, direct S3 uploads, SQS workers, Sharp images, MediaConvert HLS, signed CloudFront delivery. |
| [Discovery](orbit/packages/backend/DISCOVERY.md) | Sharded publication index, bounded follow queries and local benchmarks with up to 120,000 synthetic profiles. |
| [Social and moderation](orbit/packages/backend/SOCIAL.md) | Likes, comments, saves, the report queue, web decisions, private notices, [appeal verification](orbit/packages/backend/VERIFY-APPEAL.md) and restoration. |
| [Support](orbit/packages/backend/SUPPORT.md) | Private requests, replies, withdrawal, expiry and operator access. |
| [Payments](orbit/packages/backend/BILLING.md) | Secure configuration, Stripe Connect onboarding, signed webhooks and entitlement reconciliation. |
| [AWS release](orbit/infra/README.md) | CDK stages, deployment checks, static publishing, rollback, cost controls and incident response. |

## Before opening production

1. Provision an isolated production stage with its own Firebase project, service credentials, signing keys and authorized web origin. Review the CDK diff and test backup recovery, rollback and alert delivery.
2. Assign operators for support, account deletion requests, abuse reports and appeals. Review privacy, retention, terms, rights, prohibited content, tax and refund policies. The current content policy is for non-explicit creative work.
3. Obtain provider approval for the business model. Complete the [sandbox checklist](orbit/packages/backend/BILLING.md) before enabling live payments. Never rely on a browser redirect for access.
4. Configure an AWS Budget with a monitored recipient. Verify actual spend per upload, minute of video and feed session. Storage, queue polling and traffic can incur costs. The default site-wide daily reservation limits are 20 videos and 1,024 MiB of photos and avatars. Alerts and throttles cannot guarantee a dollar ceiling.
5. Run cost-bounded load tests on an isolated stage before raising quotas. Validate hot creators, skewed follower counts, media delivery, p95 latency, throttles, retry rates and queue backlog. A synthetic benchmark cannot establish live capacity. Following rotates one page at a time through groups of up to 12 creators. Measure actual read capacity and creator coverage for viewers following many active accounts.
