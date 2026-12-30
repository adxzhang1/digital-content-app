# Backend

The [CDK stack](../../infra/lib/application-stack.ts) connects API Gateway to Lambda handlers, DynamoDB tables, private S3 media storage, CloudFront and asynchronous media workers. See [discovery and following](DISCOVERY.md), [comments, saves and moderation](SOCIAL.md) and [Stripe memberships](BILLING.md) for the other routes and operating procedures.

Start with [moderator access](MODERATOR-ACCESS.md) to authorize a verified reviewer, then follow the [web review and appeal workflow](SOCIAL.md#web-reviewers). A deploy alone grants no accounts access.

## Session checks

The Lambda authorizer uses [Firebase Admin revocation checks](https://firebase.google.com/docs/reference/admin/node/firebase-admin.auth.baseauth#baseauthverifyidtoken) on every invocation. It rejects disabled accounts, revoked or invalid ID tokens and failed verification attempts before reading the DynamoDB account record. The Firebase service account needs [`firebaseauth.users.get`](https://docs.cloud.google.com/identity-platform/docs/reference/rest/v1/projects.accounts/lookup) in the correct project. Test an authenticated request with that stage's service account before release. Missing permission or a Firebase outage can block protected API requests.

[API Gateway caches the decision](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-lambda-authorizer.html) for 60 seconds by Authorization header across protected routes. A cache miss adds a Firebase account lookup. A cached decision can persist for up to a minute after [session revocation](https://firebase.google.com/docs/auth/admin/manage-sessions) or recovery from a temporary failure. A valid decision identifies the caller. Each handler still checks its own permissions, including access to the caller's support requests. Already-issued media links expire separately.

## Publishing

Both `POST /posts/upload` and `POST /me/profile-picture` require a completed profile and a Firebase ID token with a verified email. Refresh the token after verification. The API checks active ownership during the reservation transaction and checks again before queueing media. Completion also requires a verified email.

1. A creator requests a reservation with `POST /posts/upload`, passing their own `profileId` and an ordered `media` list of `{contentType, sizeBytes}` objects. The server generates all IDs and object keys. The response includes a 15-minute S3 POST policy for each file.
2. Upload each original directly to the signed S3 endpoint. Call `POST /posts` with the returned `postId`, the same profile, ordered media descriptors, a caption of up to 2,200 characters and an explicit `visibility`. A conditional write binds the one-hour reservation to this exact submission. A changed, expired or already processed reservation returns 409.
3. Check `GET /posts/{postId}` as the owner. The post moves from `PROCESSING` to `READY` or `FAILED`. Only a ready post joins the profile and discovery indexes. Workers process each SQS record independently. The queues send persistent failures to their dead-letter queues after five receives. Check worker logs and post status before redriving. A failed post needs a fresh upload.
4. Owners can send `PATCH /profiles/{username}/posts/{postId}` with `caption`, `publicPreview` or both to edit a ready post. The audience cannot be changed in place. DELETE hides the post and removes index keys. The explicit `deleteMode=force` option also removes the media and replaces the post with a minimal 24-hour acknowledgement. Social records and previously delivered copies have separate lifetimes.

### Interrupted uploads and deletions

Post and profile picture completion keep the expiring `UPLOADING` reservation until SQS accepts a ticket. The producer normally confirms `PROCESSING` immediately. The worker can confirm the same ticket independently if the producer stops after delivery. Deploy the ticket-aware workers first. During a rollback, keep them in place until any outstanding tickets drain. The workers also accept older jobs already marked `PROCESSING`.

On a timeout or `503 QUEUE_UNAVAILABLE`, check the owner's post or profile picture status. If still `UPLOADING`, wait at least 10 seconds before explicitly retrying the identical request. Earlier retries can receive `429 QUEUE_RETRY_LATER`. A new upload spends another reservation. On a confirmed `PROCESSING` response, follow the existing job.

Permanent deletion hides the post before removing its files. A second request while deletion holds a lease returns `409 PURGE_IN_PROGRESS`. Wait one minute before retrying. A `503 MEDIA_DELETE_INCOMPLETE` leaves the media references intact for the next authorized attempt. A timeout is inconclusive. Retry the same post ID as its owner. Neither in-flight processing nor an unverified old deletion is eligible for automatic removal. Older video tombstones without proof of publication require manual review.

### Public previews

For a `FOLLOWERS` or `MEMBERS` post, a creator may include `publicPreview` in `POST /posts`. Anyone, including a signed-out visitor, can read this line. The field accepts plain text up to 100 UTF-16 code units after trimming, matching the browser input. Line breaks, control characters and `null` are invalid. The API never generates a preview from the caption or media. Existing posts have no preview unless the creator adds one.

On PATCH, omitted fields keep their stored values. Send `{"publicPreview":""}` to remove the preview while keeping the caption. A successful edit returns `{post:{postId,caption,updatedAt,publicPreview?}}`. A nonempty preview on an ineligible post returns 400 with `INVALID_POST`. Public discovery responses can remain cached for 15 seconds after an edit.

When set, the separate `publicPreview` field appears in feed cards, profile post summaries, full details and creator insights. A locked detail response returns it at the top level alongside `POST_LOCKED`, `profileId` and `visibility`. A denial never contains a post object, caption or media.

## Audience controls

Public creator records use `profileId`. The private account ID remains on the owner's account response. A creator profile is available when it exists, has no `deletedAt` attribute and either has `status: ACTIVE` or predates the status field. Username lookups verify the handle against the current record. Content reads recheck the creator independently of cached sign-in state. A suspended creator's profile, posts, avatars and authored comments disappear from new content responses. A matching account can still reach its billing controls. A profile suspension does not cancel subscriptions, erase stored items or revoke existing URLs.

| Stored visibility | Viewers allowed to read media and captions |
| --- | --- |
| `PUBLIC` | Everyone |
| `FOLLOWERS` | The creator, active followers and current paid members |
| `MEMBERS` | The creator and current paid members |
| Missing on older posts | Signed-in viewers with completed profiles. The API reports `SIGNED_IN` and skips discovery. |

The API rejects new members-only posts when creator billing is unavailable. It verifies current grants with strongly consistent reads before issuing [CloudFront signed URLs](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-signed-urls.html). A URL already issued can remain usable for 30 minutes after a follow ends, a membership lapses or a post is hidden. Treat signed URLs as temporary credentials and keep query strings out of analytics.

HLS playlists carry temporary credentials for nested playlists and video segments. The manifest handler sends `Cache-Control: private, no-store`. CloudFront bypasses caching for playlists and disables media access logging to avoid recording those credentials.

`GET /profiles/{username}/posts` uses the signed-in viewer. The equivalent `GET /public/profiles/{username}/posts` always uses the anonymous view. Both list at most 36 records, newest first. Pass the URL-encoded `nextCursor` back as `cursor` until it is absent. Stale index entries can leave a short or empty page. A locked entry has no caption or thumbnail. The `thumbnailIds` query accepts up to 24 comma-separated IDs, rechecks the profile, status and audience and skips inaccessible thumbnails. Append `/{postId}` to either route for full detail. Locked details return 403 with `POST_LOCKED`, profile ID and audience.

## Creator insights

`GET /me/insights` requires an onboarded creator and always uses the profile in the Firebase authorizer context. It returns `{asOf, partial, posts}` with up to 100 published posts in descending creation order. Each entry contains `postId`, `createdAt`, `visibility`, `caption`, `mediaType`, `likeCount`, `commentCount` and an optional signed `thumbnailUrl`. The counters reflect current likes and comments on the returned posts. Views, revenue and historical interaction times are unavailable.

The endpoint reads at most two GSI1 pages. It checks each candidate against the current base record in a strongly consistent batch before sharing any data. Each page has at most 100 candidates and only unprocessed keys are retried, up to four attempts. `partial` means additional entries exist or the page budget ran out. `asOf` is the UTC request time. A newly published post may still be propagating through the index, and counters can change during the request. Avoid treating these results as a complete account history.

## Upload and transcode limits

| Resource | Limit |
| --- | --- |
| Photo post | 1–10 JPEG, PNG or WebP images. Each file has a 10 MiB limit and a 55 megapixel decode limit. |
| Avatar | One image with the same limits |
| Video post | One MP4, MOV or WebM, up to 50 MiB, 180 seconds and 9 megapixels per frame |
| Per creator per UTC day | 20 post reservations including at most 5 videos, plus 10 avatar reservations |
| Per stack per UTC day | 20 video reservations and 1,024 MiB of photo and avatar reservations by default |

A transaction reserves quota **before** issuing upload URLs. Abandoned grants count toward the limit. The image counter debits the full signed byte allowance of every file, including each member of a photo album. Set the CDK context values `-c imageUploadMiBPerDay=1024` and `-c videoUploadsPerDay=20` on deployments to tune the limits. Setting either limit to zero disables new reservations of that kind. Review actual output minutes, delivery, storage, Lambda and database usage before increasing it. Reservation counts cannot guarantee a dollar ceiling.

Workers check the current creator before processing a queued upload. Both video dispatch and the final publication transaction require the creator to remain active. New uploads also require the same account that reserved the media. A removed creator's pending job fails without another paid dispatch. Already submitted video jobs can still incur processing and storage costs. Their output stays private.

Image workers validate and resize all photos before writing the first output. Each attempt has a unique output prefix. On a partial S3 write failure or a definitive publication rejection the worker attempts to remove only its own new outputs. A worker timeout or an ambiguous database commit can still leave unreferenced files. Reconcile the affected post or avatar metadata before removing any such files. The worker avoids deleting files that may already be published.

The worker copies each video into an uploader-inaccessible prefix before calling [MediaConvert Probe](https://docs.aws.amazon.com/mediaconvert/latest/apireference/probe.html). It rejects absent or excessive duration, then conditionally claims a dispatch and submits that exact input for 30 fps HLS encoding. The job uses [automatic rotation](https://docs.aws.amazon.com/mediaconvert/latest/ug/auto-rotate.html) and omits audio output for silent clips. Redelivery cannot start another job for the same claim. EventBridge completes the matching job. Drain active video jobs before deploying a change to the MediaConvert role's permitted prefixes.

### Location privacy

The browser sends the selected files unchanged to private storage. Originals, video input copies and browser drafts may contain GPS coordinates. Remove location information before selecting files if it must stay off the service. S3 schedules new inputs under `posts/original-v2/`, `profiles/original-v2/` and `posts/input-v2/` for expiration after 30 days. Earlier originals, processed assets and local drafts are outside that policy.

[Synthetic tests](src/handlers/media-location.test.ts) verify that Sharp strips EXIF and XMP location data from published photos, both avatar sizes and WebP previews, including previews made from video posters. The original MediaConvert JPEG poster and HLS output can also reach viewers. Their metadata has not been verified.

## DynamoDB keys

All tables use string partition and sort keys. The table names here are CDK construct IDs.

| Table | Record | PK | SK |
| --- | --- | --- | --- |
| UsersTable | Account | `USER#<userId>` | `METADATA` |
| UsersTable | Authorizer lookup | `FIREBASE_UID#<firebaseUid>` | `METADATA` |
| ProfilesTable | Creator profile | `PROFILE#<profileId>` | `METADATA` |
| ProfilesTable | Username lookup | `USERNAME#<username>` | `METADATA` |
| ProfilesTable | Avatar processing | `PROFILE_IMAGE#<imageId>` | `METADATA` |
| PostsTable | Upload reservation, then post | `POST#<postId>` | `METADATA` |
| PostsTable | Like | `POST#<postId>` | `LIKE#<userId>` |
| PostsTable | Upload counter | `UPLOAD_QUOTA#<profileId or SITE>` | `<UTC date>#<POST, VIDEO, AVATAR or IMAGE_BYTES>` |
| SubscriptionsTable | Free follow | `USER#<userId>` | `SUBSCRIPTION#<profileId>` |

DynamoDB TTL on `PostsTable.expiresAt` eventually removes expired reservations and quota records. Each UTC day has a fresh sort key. New avatar reservations have their own one-hour expiry in `ProfilesTable.uploadExpiresAt`. Finalization atomically checks and removes the reservation expiry before processing. Existing account and avatar metadata have no TTL field added by this deployment. Both profile and discovery indexes sort by `POST#<createdAt>#<postId>`. GSI1 groups posts under `PROFILE#<profileId>` and GSI2 uses the discovery shards. POST and DELETE on `/profiles/{username}/posts/{postId}/like` atomically change a viewer's marker and the post counter.

## Verification

Run from the repository root.

```sh
npm run typecheck --workspace=@digital-content/backend
node --import tsx --test orbit/packages/backend/src/{lib,handlers}/*.test.ts
```

The unit tests stub service calls. Run the [DynamoDB Local media suite](scripts/media-local.md) to exercise actual queue and deletion state transitions with stubbed SQS and S3 clients. Before launch, use a development stack to verify a photo upload, rotated video with sound, silent video, private thumbnail refresh and access removal using separate creator and viewer accounts.
