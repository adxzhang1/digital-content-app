# AWS release and operations

Deploy the API and static hosting first. The web build embeds the API endpoint. CDK provisions a private site bucket and a separate signed media distribution. A CloudFront function maps dynamic profile links and Next router payloads to two exported page shells. The browser URL still identifies the creator and post.

## Prepare a stage

Use Node 22 or newer, npm 11 or newer, AWS CLI v2, and a CDK-bootstrapped account and region. Run commands from the repository root. Each stage requires its own SSM parameters in the deployment region.

| Parameter under `/digital-content/<stage>/` | Type | Value |
| --- | --- | --- |
| `firebase-service-account` | SecureString | Firebase Admin service account JSON |
| `media-signing-public-key` | String | CloudFront public key in PEM format |
| `media-signing-private-key` | SecureString | Matching private key in PEM format |
| `stripe-config` | SecureString | Optional, see [billing setup](../packages/backend/BILLING.md) |

Use the corresponding Firebase web app settings in `apps/web/.env.local`. Keep service credentials out of the web build. Add the deployed CloudFront domain to Firebase's authorized domains when required by the chosen sign-in flow.

## Release

The commands below target the existing dev stage with Stripe disabled. Review the account, region, stack diff and context settings first. Set the same context options on each diff and deployment.

```sh
npm ci
aws sts get-caller-identity
aws configure get region
npm run typecheck
npm test --workspace=@digital-content/infra
npm run cdk -- diff
npm run deploy -- --outputs-file /tmp/digital-content-outputs.json
export NEXT_PUBLIC_API_URL="$(node -p "require('/tmp/digital-content-outputs.json')['DigitalContentApp-dev'].ApiUrl")"
npm run build --workspace=web
npm run publish:web --workspace=@digital-content/infra -- /tmp/digital-content-outputs.json --dry-run
npm run publish:web --workspace=@digital-content/infra -- /tmp/digital-content-outputs.json
```

The publisher verifies the selected stack and build endpoint, uploads assets before HTML, and requests one wildcard invalidation. It leaves previous chunks in place for open tabs. Retain the last known good static export in your release system. To roll back the UI, restore that export to `apps/web/out` and run the publisher again against the same API.

| CDK context | Effect |
| --- | --- |
| `-c stage=prod` | Creates a separate `DigitalContentApp-prod` stack. Use its outputs and distinct Firebase and SSM settings. Enables DynamoDB point-in-time recovery and deletion protection, stack termination protection, and web-origin restrictions for CORS. |
| `-c stripe=test` or `-c stripe=live` | Test is available in dev and live in prod. **Repeat this flag on every billing-enabled deploy.** Disabling the API would turn off portal access and paid entitlements while existing Stripe subscriptions continue billing. |
| `-c videoUploadsPerDay=20` | Sets site-wide video upload reservations per UTC day. The default is 20. Set to 0 to stop issuing new video grants. |
| `-c budgetEmail=ops@example.com -c budgetUsd=10` | Optional monthly account-wide AWS Budget with email alerts above 50%, 80% and 100% of the chosen amount. Alerts can arrive after spend has accrued. Spending can exceed the budget. |

After a release, verify `GET /health`, `GET /discover`, a profile deep link, a paid-content denial without entitlement, and an authenticated upload. Wait for the posts table's `GSI2` index to become active before assessing the feed. A first deployment to an empty account has no creator posts.

## Billing during deployment

Use `npm run deploy` or `npm run cdk -- deploy` with this project's CDK app. If Stripe mode is omitted, these commands check both deployed billing Lambdas in the account and region selected by CDK. New stacks and stacks with billing disabled can proceed. The check stops deployments that would disable existing billing, cannot verify the deployed configuration, or use a different AWS CLI account. Pass `--profile` to select a named profile for both CDK and the check.

The check uses AWS CLI v2 with `sts:GetCallerIdentity`, `cloudformation:ListStackResources` and `lambda:GetFunctionConfiguration`. It never retrieves Stripe secrets. Local synth and diff remain independent of this check. Running the CDK executable directly, replacing the app with a prebuilt assembly, or executing a prepared change set skips the check. Review those releases for continuity of billing before execution.

## Operations and cost

- API Gateway defaults to 40 requests per second per route in dev and 500 in prod. Upload and Stripe initiation routes have lower limits of 2 and 20 respectively. Burst traffic, distribution requests and other service costs can exceed these rates. Raise limits only with load tests and account quota checks.
- The API uses Lambda, on-demand DynamoDB, SQS and direct S3 uploads. MediaConvert runs on accepted videos. Storage, recovery, data transfer, logs, and [SQS polling](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-scaling.html) can generate charges even with little traffic. The prod queue mappings cap concurrency at 20 per worker.
- New temporary uploads and video snapshots expire after 30 days. Processed posts, older originals, the site bucket and data tables persist. Retire unreferenced static releases after checking open-client and rollback requirements. Account for retained resources when decommissioning a stage.
- Inspect 5xx responses, Lambda errors and throttles, the age of the oldest queued message, and both dead-letter queues. Jobs move there after five unsuccessful deliveries. Review worker logs, correct the failure, and verify each job is still eligible before redriving. Lambda application logs expire after 14 days. Media distribution logs expire after seven days and can contain short-lived signed URL parameters.
- The Linux x86-64 Sharp layer builds from `layers/sharp/nodejs/package-lock.json` without a Docker daemon. Update the pinned package and regenerate that lock when changing the backend Sharp version.
