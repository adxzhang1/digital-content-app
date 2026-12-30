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

Use the corresponding Firebase web app settings in `orbit/apps/web/.env.local` for development. Keep service credentials out of the web build. Add the deployed CloudFront domain to Firebase's authorized domains when required by the chosen sign-in flow.

For production, configure the four `NEXT_PUBLIC_FIREBASE_*` variables from the production web app and set `NEXT_PUBLIC_API_URL` from the production stack. Separately pin the approved public Firebase web app JSON in the release environment as `ORBIT_PROD_FIREBASE_CONFIG`. It must include `apiKey`, `authDomain`, `projectId` and `appId`. Use an independently reviewed value so inheriting a developer's environment will fail the check. Keep Firebase Admin service account JSON exclusively in the secure backend configuration.

The production publisher checks the actual exported JavaScript before any AWS calls, including during a dry run or rollback. It rejects missing or mismatched settings, mixed configurations and an unrecognized config format. If a web build changes the shape of the exported config object, review `scripts/check-web-config.mjs` and its tests. This local check cannot verify the Firebase project used by the deployed backend. Confirm sign-in on the target stage.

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

The publisher verifies the selected stack and build endpoint, uploads assets before HTML, and requests one wildcard invalidation. It syncs immutable chunks and recopies mutable assets on each publish to restore even same-size files with older timestamps. Publishing preserves previous chunks for open tabs. **Removing a page or file from the export leaves the previous URL available.**

After deploying the moderation handler, run the read-only role check from the repository root before [granting moderator access](../packages/backend/MODERATOR-ACCESS.md).

```sh
AWS_REGION=us-west-2 node orbit/infra/scripts/check-moderation-role.mjs dev
```

Choose the deployed region and stage. The caller needs `cloudformation:ListStackResources`, `iam:GetRole` and `iam:SimulatePrincipalPolicy`. The check uses synthetic keys and the deployed Lambda role to simulate expected table access and denials. It reads no app records and grants no privileges. It complements the [local transaction suite](../packages/backend/scripts/moderation-local.md) and [hosted access tests](../packages/backend/ACCEPTANCE.md). It cannot establish that a live reviewer successfully submitted a decision.

Keep `dynamodb:EnclosingOperation` on the three ordinary write actions. The [DynamoDB authorization reference](https://docs.aws.amazon.com/service-authorization/latest/reference/list_dynamodb.html) lists different supported condition keys for `ConditionCheckItem`. Requiring that extra condition on a check caused the [IAM policy simulator](https://docs.aws.amazon.com/cli/latest/reference/iam/simulate-principal-policy.html) to deny the action. Preserve the partition restrictions and the no-return-value condition on all transaction items.

Keep the last known good static export, matching source revision, CDK context and stack outputs in your release system. To roll back the UI, restore that exact export to a clean `orbit/apps/web/out`, dry-run the publisher against the same API and publish again. Verify the home page, profile links and sign-in after invalidation. The publisher updates files in sequence, so an interrupted publish can leave a partial release. For an API rollback, review the previous revision's CDK diff for retained data compatibility and use the original stage, billing, budget and upload limits.

To review retired URLs, run this optional read-only command with the exact deployed export still in `orbit/apps/web/out`.

```sh
npm run publish:web --workspace=@digital-content/infra -- /tmp/digital-content-outputs.json --plan-retention
```

The report compares the deployed home page and up to 10,000 web bucket objects against the local build. It lists missing pages, router payloads and other files separately from old chunks. Keep assets referenced by active or rollback releases. The 30-day chunk threshold uses upload time and cannot establish when a chunk was last used. Review any retired pages for continued public exposure. No files are deleted by this command or during release.

| CDK context | Effect |
| --- | --- |
| `-c stage=prod` | Creates a separate `DigitalContentApp-prod` stack. Use its outputs and distinct Firebase and SSM settings. Enables DynamoDB point-in-time recovery and deletion protection, stack termination protection, and web-origin restrictions for CORS. |
| `-c stripe=test` or `-c stripe=live` | Test is available in dev and live in prod. **Repeat this flag on every billing-enabled deploy.** Disabling the API would turn off portal access and paid entitlements while existing Stripe subscriptions continue billing. |
| `-c videoUploadsPerDay=20` | Sets site-wide video upload reservations per UTC day. The default is 20. Set to 0 to stop issuing new video grants. |
| `-c imageUploadMiBPerDay=1024` | Sets the combined reservation budget for images and avatars in MiB per UTC day. Zero disables new grants. The limit is charged at reservation time, including abandoned uploads. |
| `-c budgetEmail=ops@example.com -c budgetUsd=10` | Optional monthly account-wide AWS Budget with email alerts above 50%, 80% and 100% of the chosen amount. Repeat both flags on subsequent deployments. Omitting the amount alone resets it to 10 USD. Alerts can arrive after spend has accrued. Spending can exceed the budget. |

After a release, verify `GET /health`, `GET /discover`, a profile deep link, a paid-content denial without entitlement, and an authenticated upload. Wait for the posts table's `GSI2` index to become active before assessing the feed. A first deployment to an empty account has no creator posts.

## Deployment checks for upload limits, billing and budget alerts

Use `npm run deploy` or `npm run cdk -- deploy` with this project's CDK app. If Stripe mode is omitted, these commands check both deployed billing Lambdas in the account and region selected by CDK. If budget settings are omitted, the commands check for an existing budget in the target stack. New stacks can proceed. The check stops deployments that would disable existing billing, remove budget alerts, cannot verify the deployed configuration, or use a different AWS CLI account. Pass `--profile` to select a named profile for both CDK and the check.

Repeat custom upload limits on each deployment. If a limit is omitted, the check compares the default against the deployed post upload function and, for images, the avatar upload function. It stops if either limit would increase, even when billing and budget flags are present. For example, pass `-c videoUploadsPerDay=0` to keep video grants paused or `-c videoUploadsPerDay=20` to explicitly restore the default. Each limit is independent. Omitting a higher limit lowers it to the default. First deployments and older functions without these variables use the defaults.

The check uses AWS CLI v2 with `sts:GetCallerIdentity`, `cloudformation:ListStackResources` and, when checking Stripe mode or upload limits, `lambda:GetFunctionConfiguration`. It never retrieves Stripe secrets or existing budget recipient addresses. Local synth and diff remain independent of this check. Running the CDK executable directly, replacing the app with a prebuilt assembly, or executing a prepared change set skips the check. Review upload limits, billing and alerts before executing those releases.

## Operations and cost

For an on-demand snapshot in the active AWS account and region, run `npm run status --workspace=@digital-content/infra -- dev` or change the stage to `prod`. The command reads current approximate SQS counts and the last 15 full minutes of standard [HTTP API metrics](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-metrics.html), EventBridge delivery failures, completion Lambda errors and throttles, and failures to send to the completion queue. Latency is the largest one-minute p95 in milliseconds. A null metric means no samples were reported. A null `queues.VideoCompletionDLQ` means the release has no completion failure queue.

The command exits with status 2 for observed API server errors, any of the video completion failures or throttles, or waiting or in-flight dead letters. A transient error may already have recovered. The command uses `cloudformation:ListStackResources`, `cloudwatch:GetMetricStatistics` and `sqs:GetQueueAttributes`. It reads no messages and creates no monitoring resources or polling schedules. These reads use ordinary AWS API quotas.

- API Gateway defaults to 40 requests per second per route in dev and 500 in prod. Creator search is limited to 10 and 100 respectively. Upload, moderation, support submission and Stripe initiation routes have lower limits of 2 and 20 respectively. Burst traffic, distribution requests and other service costs can exceed these rates. Raise limits only with load tests and account quota checks.
- The API uses Lambda, on-demand DynamoDB, SQS and direct S3 uploads. MediaConvert runs on accepted videos. Storage, recovery, data transfer, logs, and [SQS polling](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-scaling.html) can generate charges even with little traffic. The prod queue mappings cap concurrency at 20 per worker.
- New temporary uploads and video snapshots expire after 30 days. DynamoDB uses `expiresAt` for abandoned post reservations, quota counters and inbox events. Profiles use the separate `uploadExpiresAt` field on temporary avatar upload records. Finalization removes upload TTL fields. Processed posts, older originals, the site bucket and data tables persist. Account for retained resources when decommissioning a stage.
- Inspect 5xx responses, Lambda errors and throttles, and the age of the oldest queued message. The two upload workers each have a dead-letter queue for jobs that fail five deliveries. Review worker logs, correct the failure, and verify each job is still eligible before redriving. Lambda application logs expire after 14 days.
- Media distribution access logging is disabled because signed query strings contain playback credentials. Existing files in the private log bucket expire under its seven-day lifecycle rule. Signed HLS playlists use `Cache-Control: private, no-store` and bypass CloudFront caching. Keep signed URLs out of analytics and support tickets.
- The Linux x86-64 Sharp layer builds from `layers/sharp/nodejs/package-lock.json` without a Docker daemon. Update the pinned package and regenerate that lock when changing the backend Sharp version.

### Video completion recovery

MediaConvert sends terminal events through EventBridge. A matching `COMPLETE` event publishes the post if its creator is still active. Matching `CANCELED` and `ERROR` events mark a processing post as failed. The separate `VideoCompletionDLQ` captures failed EventBridge delivery and exhausted asynchronous Lambda invocations. It uses SQS-managed encryption, keeps messages for 14 days and survives stack removal. Successful invocations send no queue messages. There is no consumer, automatic replay or periodic queue polling.

1. Investigate before the messages expire. An EventBridge delivery failure contains the original event. A Lambda failure record carries that event in `requestPayload`. Treat both as private operational data. If `deliveryCaptureFailures` or `handlerCaptureFailures` is positive, a record may be missing. Inspect the rule, permissions, function logs and MediaConvert job history even if the queue is empty.
2. Check the original event against the stage, account, region, media bucket, job and post. Verify the stored job and dispatch identifiers when present. Older dev jobs may lack bucket or dispatch metadata. Verify those jobs manually against their output path and post. Skip deleted, settled or mismatched records.
3. Once the fault is fixed, replay only the verified original event directly to that stage's `CompletePostVideoProcessingHandler` for a still-processing post. Never enqueue the event or its wrapper on an upload queue or submit another MediaConvert job. Check the final post state before acknowledging the failure record. An event that never reached the rule cannot be recovered from this queue.
