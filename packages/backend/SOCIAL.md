# Social interactions

All social endpoints require a Firebase token and completed account setup. The requester must currently have access to a published post to read, add or report comments or add a bookmark. A viewer may report the post itself if they can see the full post or its public preview. New comments, likes and follows check the actor’s active profile and account ownership inside the transaction. A viewer can withdraw a follow even after a creator’s profile becomes inactive. A viewer can always inspect and remove their own bookmarks, including after membership expiry.

| Method and path | Behavior |
| --- | --- |
| GET /me/activity | Returns a page of the creator’s own current likes, follows and comments. |
| PUT /me/activity/read | Accepts `throughId` and returns the latest acknowledged event ID. |
| GET /me/saved | Returns `saved` in descending post ID order (newest UUIDv7 posts first). Deleted or inaccessible entries contain only a post ID. |
| GET, PUT, DELETE /posts/{postId}/saved | Returns, sets or clears the viewer's `saved` flag. |
| GET /posts/{postId}/comments | Returns `comments` with current author names and viewer-specific `canDelete`, newest first. |
| POST /posts/{postId}/comments | Accepts `body` with 1 to 500 characters and an optional UUIDv4 `requestId` for retries. Limited to one comment per account per two seconds. |
| DELETE /posts/{postId}/comments/{commentId} | Allows only the comment author or post owner to delete a known comment from a READY post, including after access expires or a profile becomes inactive. |
| POST /posts/{postId}/reports | Accepts a `target` of `post` or `preview` and a `reason` of `spam`, `harassment`, `unsafe`, `rights` or `other`. |
| POST /posts/{postId}/comments/{commentId}/reports | Accepts the same reasons for another person’s comment on a currently accessible post. |

List requests return at most 24 items. Pass `nextCursor` back as `?cursor=…` to continue within the same list.

## PostsTable

| Record | PK | SK |
| --- | --- | --- |
| Bookmark | USER#userId | SAVED#postId |
| Comment | POST#postId | COMMENT#commentId |
| Comment retry | USER#userId | COMMENT_REQUEST#requestId |
| Activity | PROFILE#recipientProfileId | ACTIVITY#uuidv7 |
| Read watermark | PROFILE#recipientProfileId | ACTIVITY_READ |
| Rate limit | USER#userId | LAST_COMMENT |
| Open report | MODERATION#OPEN | POST#postId#USER#userId |
| Open comment report | MODERATION#OPEN | POST#postId#COMMENT#commentId#USER#userId |
| Web decision | MODERATION#CLOSED | REVIEW#uuidv7 |
| Operator CLI decision | MODERATION#CLOSED | CASE#caseId#uuid |

Comment creation and removal update the post's `commentCount` in the same transaction. Bookmark resolution reads the metadata and current viewer entitlements before signing thumbnail URLs. No media URLs are persisted in bookmarks.

Withdrawing a comment by ID does not restore access. An unavailable post, unknown comment and someone else’s comment produce the same 404 response for a non-owner. Hidden and deleted posts require operator review. Deleting the post metadata does not delete the associated social records. Inactive authors’ comments are omitted from lists and can still count toward totals. There is no automatic expiry for the comment itself. A deleted comment’s retry receipt retains the two IDs until DynamoDB TTL removes the receipt, and cannot recreate the comment during that time.

## Creator activity

Each new like, follow or comment writes at most one inbox entry in the same transaction as the action. The actor’s own posts generate no entries. There is no backfill, polling loop or scheduled fanout. Inbox entries expire after 60 days using the existing `expiresAt` TTL in PostsTable. The watermark is one durable record per recipient.

The follow and like markers store their event ID. Unfollowing or unliking removes the matching event. A new follow gets a fresh ID. Comments use the same UUIDv7 for the comment and its event. The composer generates a fresh request UUID for each submission and reuses it after a dropped response. A receipt scoped to the submitting account is retained for at least 24 hours. Replaying the same request returns the original comment ID. Reusing a request UUID with a different post, different text or a since-deleted comment returns 409. The receipt stores no comment text.

`GET /me/activity` queries at most 24 inbox records newest first. Strongly consistent batch reads check the action marker, post ownership, publication status and actor identity. This limits reads to the current page and skips expired events even if TTL cleanup is delayed. A page can be empty and still have a `nextCursor`. The cursor supplies only a UUID suffix. Authentication always determines the recipient.

Each social event returns `id`, `kind` (`LIKE`, `FOLLOW` or `COMMENT`), `createdAt`, `read` and a public actor summary. Likes and comments also carry `postId`. The response excludes private user IDs, captions, post media and comment text. A profile picture, when available, uses a signed small avatar URL.

Use `GET /me/activity?notices=1` to include private `MODERATION` notices in the same feed. A web decision that affects content writes a notice to the affected author in the same transaction. A removed comment goes to the commenter. Other actions go to the post creator. A dismissal sends nothing. Notices follow the same 60-day expiry and read watermark. A notice has its own event ID, a separate case ID, action, rationale, time and target IDs. It has no actor, reporter or copy of the content. A restoration references the original case. Older clients omit notices.

An affected author can use **Activity → Notices → Copy case ID** and **Appeal decision**. Paste the ID into the private Help message. The appeal link opens the topic without putting a case reference into browser history.

Pass the newest seen event ID to `PUT /me/activity/read` as `{"throughId":"…"}`. The transaction checks that the event still exists in this recipient’s inbox and has not expired. It advances the read boundary by UUIDv7 order. Older or repeated requests return the existing boundary. If the event is gone, refresh the inbox after the 404 response.

## Report review

For a locked post, **More options → Report preview** is available when the creator publishes a public line on a `FOLLOWERS` or `MEMBERS` post. Signing in is required. The server checks the stored preview independently of the request. The transaction requires a matching preview and audience, a `READY` post and an active creator. It never fetches the private caption or media. Reporting does not follow the creator, grant access, or send them an activity event.

An explicit post report requires access to the full post. For older clients that omit the target, the server chooses preview when one is visible and otherwise checks full access. The first open report from the same account for a post or preview keeps its original target and reason. Each comment has an independent report key.

### Web reviewers

An operator first [grants moderator access](MODERATOR-ACCESS.md) to an approved account. Sign in with a verified email and open **More → Moderation** or `/moderation/`. After a recent access change, wait up to a minute and reload to refresh the menu. The static page contains no report data.

1. Filter **Open reports** by type or reason. Each page reads at most 20 reports in target key order. A filtered or ineligible page can be empty while a next page is available.
2. Open one report. Read the current content, which may have changed since the report. Only full post reports and eligible hidden posts offer **Show media**. Media links expire in about five minutes. Use **Reload media** to request fresh links. A comment review shows only that comment. A preview review shows only the public line.
3. Select an action, choose a reason and confirm. Dismissing a report changes no content. Each decision closes one report. Other reports stay open. A missing or inactive target allows dismissal only. Older post reports with an ambiguous target allow only preview inspection and dismissal in the web app.
4. Check **Decisions** for the latest eligible web actions. Paste an appeal reference into **Find by case ID** to look up one decision. Expand **Case details** to match a case, post, comment or linked restoration. Consult the restricted operator log for CLI actions. Keep appeal correspondence in the [support workflow](SUPPORT.md).

| Action | Effect |
| --- | --- |
| Hide post | Withdraws the post from both indexes and blocks normal viewing. Existing signed links may work until expiry. The media remains stored. |
| Restore post | Reopens the matching web hide for inspection before a separate decision. Restoration requires the same hidden revision, publication date and audience and an active creator. It preserves the original date and discovery eligibility. |
| Clear preview | Permanently removes the public line. The underlying post and audience are unchanged. |
| Remove comment | Permanently deletes the comment, updates the count and withdraws its matching notification in one transaction. |

If a review expires or the content changes, refresh and inspect it again. If a write loses its response, check **Decisions** and the current report before taking any further action. There is no automatic offline replay. Switching apps drops the open review and refreshes the list on return. An unattended review clears after 15 minutes without polling the API.

### Protected API

| Method and path | Accepted input |
| --- | --- |
| GET /moderation/reports | Optional `target`, `reason` and opaque `cursor` query parameters. |
| POST /moderation/review | Send `lookupCaseId` alone for a metadata lookup. For a separate inspection send either `reportToken` or a hidden post's `caseId`. Set `includeMedia: true` only after a reviewer requests the media. |
| POST /moderation/decisions | Latest `reviewToken`, `action`, `rationale` and `confirm: true`. |
| GET /moderation/decisions | Newest web decisions first. Pass the returned `nextCursor` as `cursor` for the next page. |

The API rechecks the current private grant, verified sign-in and active profile ownership. Reviewers cannot inspect their own reports, posts or current comments. A deleted comment can still have an open report, but no text or author is shown. References expire after 15 minutes and are scoped to the reviewer, grant and step. A transaction rechecks the grant, report and reviewed state. An inactive creator or comment author prevents destructive actions.

Decision records keep a private reviewer ID, target IDs, times, reason, rationale, reviewed state, per-case conflict markers and any linked case IDs. The browser receives neither reporter nor reviewer IDs. No decision copies captions, comments, media URLs or grant keys. Limit access to the database, set a retention policy and avoid logs of credentials, request bodies or media. Revocation prevents further authorized requests. It cannot recall material already viewed or signed.

Run `npm test`, `npm run test:e2e -- e2e/moderation.spec.ts`, the [DynamoDB Local transaction check](scripts/moderation-local.md) and the [iPhone Safari moderator fixture](../../e2e/ios/README.md#moderator-fixture) before a release. These checks use synthetic data.

### Operator CLI

Assign a reviewer before launch. The operator CLI uses the AWS SDK's normal credential provider chain. Run from the repository root in a private terminal after signing in to the appropriate AWS profile. Set `POSTS_TABLE_NAME` to the **physical name** of the stack's PostsTable. Check the target account, region and table before reviewing reports.

```sh
export AWS_PROFILE=orbit-reviewer
export AWS_REGION=us-west-2
export POSTS_TABLE_NAME=replace-with-the-actual-table-name
node --import tsx packages/backend/src/ops/moderate.ts
```

The default `list` operation reads up to 20 open reports in key order. Type `n` when prompted to load the next page. Press Enter to stop. The list shows the post ID, optional comment ID, report time and reason. Each comment and its parent post have separate reports. Reports about a preview and its post share a single target. Repeated reports from a viewer preserve the first reason for that target while its report is open. Open and closed records contain no copies of previews, captions or comments.

### Decide one report

Investigate the reported content with authorized review tools and record the reviewer and rationale in a restricted case log. For a full or legacy post report the CLI displays the current public preview and caption separately. For an explicit preview report the CLI reads only the public line and allows dismissal. A decision checks the post revision and exact preview value or its absence. A comment report displays only the selected comment text. The CLI does not retrieve media, grant membership, sign URLs, or reveal reporter IDs. Avoid recording terminal sessions. Both input and output must be interactive.

Run **one** of these commands depending on the outcome.

```sh
node --import tsx packages/backend/src/ops/moderate.ts resolve
node --import tsx packages/backend/src/ops/moderate.ts hide-post
node --import tsx packages/backend/src/ops/moderate.ts remove-comment
```

1. Select the report by number from the current page. Review the target ID, post status, reason and selected text.
2. Enter a non-sensitive internal case ID of up to 64 letters, digits, underscores or hyphens.
3. Enter the full confirmation shown in the terminal. Press Enter without confirming to cancel.

`resolve` closes just this report without changing the post. `hide-post` changes a published post to `HIDDEN` and removes it from both profile and discovery indexes. Other open reports remain in the inbox. No files are deleted. Existing signed media URLs may continue to work until expiry. Urgent media revocation and any later restoration require separate operations review.

`remove-comment` permanently deletes only the reviewed comment on a published post. The transaction checks the exact text and author, decrements the post counter once and withdraws any matching notification. It leaves the post published and the retry receipt in place. The confirmation must include the comment ID. For a comment that has already been removed, use `resolve`. A comment report never authorizes hiding the parent post.

A single DynamoDB transaction checks the selected report and reviewed post revision, removes that report, records a decision under `MODERATION#CLOSED`, and applies the optional hide. If the record changes or another reviewer acts first, refresh the inbox and reassess. After an ambiguous network failure, check the case log and current report state before retrying. Closed decisions keep the case reference, post ID, timestamps, reason, decision and reviewed state. Set the retention policy for those records before public operation.

### Operator permissions

Restrict the role's resource to the exact PostsTable ARN in the intended account and region. No web API, S3, signing key or billing permissions are needed. Use separate read-only and decision roles where appropriate.

| Use | DynamoDB permission | Intended partition |
| --- | --- | --- |
| List | `Query` | `MODERATION#OPEN` |
| Inspect | `GetItem` | `POST#*` |
| Decide | `DeleteItem` | `MODERATION#OPEN` |
| Decide | `PutItem` | `MODERATION#CLOSED` |
| Resolve | `ConditionCheckItem` | `POST#*` |
| Hide | `UpdateItem` | `POST#*` |
| Remove comment | `UpdateItem` | `POST#*` for the counter |
| Remove comment | `DeleteItem` | `POST#*` for the comment and `PROFILE#*` for its activity |

Use the [DynamoDB transaction IAM guidance](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis-iam.html) to require `dynamodb:EnclosingOperation = TransactWriteItems` on `PutItem`, `UpdateItem` and `DeleteItem`. Omit that condition on [`ConditionCheckItem`](https://docs.aws.amazon.com/service-authorization/latest/reference/list_dynamodb.html), where it can block legitimate checks. Restrict each permission to its intended partition and disallow returning item contents from writes and checks. Review the actual policy before use. CLI prompts apply only to this workflow. The role's grants also determine which direct AWS operations an operator can perform.

### Local tests

```sh
node --import tsx --test packages/backend/src/ops/moderation.test.ts
```

Tests use an in-process mock of the document client. They require no credentials and make no AWS requests.
