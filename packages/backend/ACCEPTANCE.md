# Live development acceptance check

This is an opt-in integration check for the deployed `DigitalContentApp-dev` stack and the `digital-content-app-dev` Firebase project. Run it after the stack update finishes. It creates real temporary data and incurs normal dev request, media and storage charges. It is excluded from all automatic tests.

## Before running

Use Node 22.9 or later with the repository dependencies installed and AWS CLI v2 authenticated to the dev account. Run from the repository root. The AWS CLI and SDK must use the same profile. Set `AWS_PROFILE` first if needed.

- AWS access must include CloudFormation stack description and resource listing, reading the dev CloudFront distribution, and DynamoDB get, query and transactional delete access on the dev app tables.
- The existing local web environment must specify `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_FIREBASE_PROJECT_ID` and `NEXT_PUBLIC_FIREBASE_API_KEY` for dev. Existing shell variables take precedence over the env file.
- Point `GOOGLE_APPLICATION_CREDENTIALS` to the local dev Firebase Admin JSON file. Keep it outside source control. Password sign-in must be enabled.

```sh
AWS_REGION=us-west-2 \
GOOGLE_APPLICATION_CREDENTIALS="<path-to-dev-service-account-json>" \
node --env-file=apps/web/.env.local packages/backend/scripts/accept-dev.mjs --run-dev
```

Without the exact `--run-dev` argument the script exits before contacting a service. It checks the stable dev stack, physical API ID, exact API and media outputs, media distribution, stack-owned resources and Firebase project. Redirects are rejected. It never prints credentials, signed URLs or raw response bodies.

After publishing the corresponding web build, append `--check-web` to the command to include a clean Chrome session at phone size. This requires installed Chrome with the Playwright dependency and permission to read the dev web distribution. Turn off debug logging. The checker verifies the stack's web distribution and URL first. Only the generated viewer credentials are used. It permits reads on the three dev origins and the necessary Firebase sign-in requests. There are no screenshots, stored browser profiles or traces.

The browser checks the locked permalink, creator-supplied public preview, sign-in return to that exact post, private caption, decoded CloudFront photo, withdrawn Help thread, sign-out and guest lock again. It visits the restricted review page as both a viewer and a guest, rejecting and failing on any request for moderation data. The API check separately verifies that editing only the caption preserves the public preview and that explicitly clearing it removes it from subsequent denials.

## Coverage and cleanup

The check creates two random `orbit-qa-` identities with reserved `@example.invalid` addresses. Firebase Admin sets the verification flags directly. It sends no email, calls no billing endpoints and submits no video.

It tests sign-in, onboarding, prefix search, verification and visibility gates, one small WebP upload, signed delivery, free following, a private orbit and conflicting edits. It then checks reactions, deduplicated comments, creator insights, private bookmarks, activity scope, read state and withdrawal. Finally, it confirms that unfollowing revokes access and deleting the orbit removes its feed.

It also opens and withdraws one synthetic ACCOUNT request, verifies its isolation from guests and the other test user, and exercises duplicate reports on the test comment. It verifies that the locked viewer can report only a preview and that a verified ordinary creator receives 403 on all four moderator routes. The synthetic reports can appear briefly in the dev review queues. There are no moderator grants, decisions, outbound notifications or staff replies.

As a final check the viewer signs in again and the script disables only that disposable Firebase identity. Its fresh token must be rejected on an authenticated route. This tests a cache miss. A previous authorization can still be cached for up to one minute.

The normal path removes social actions through the API. A `finally` block requests permanent deletion of the test photo through the authenticated owner endpoint and repeats it to check the receipt. Cleanup only deletes that post's receipt if the owner and ID match and purging has finished with no media metadata left. It removes the generated accounts, aliases, search pointers, profile quotas, watermark, retry receipt, support record, preview and comment reports and any remaining test interactions from the exact stack tables. Cleanup checks the generated user mappings and matching Firebase email before account deletion. The shared daily image quota remains charged for the test bytes. A reservation whose response never reached the client can remain until its normal expiry.

Check for a zero exit code and the cleanup confirmation. A network outage, missing permission or forced process termination may interrupt cleanup. If cleanup fails, review the disposable usernames from that run in Firebase and the matching records in the dev stack before retrying. Do not bulk-delete accounts by prefix.
