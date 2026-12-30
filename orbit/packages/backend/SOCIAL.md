# Social interactions

All social endpoints require a Firebase token and completed account setup. The requester must currently have access to a published post to read, add or report comments or add a bookmark. A viewer may report another creator’s post or public preview if they can see it. New comments, likes and follows check the actor’s active profile and account ownership inside the transaction. A viewer can withdraw a follow even after a creator’s profile becomes inactive. A viewer can always inspect and remove their own bookmarks, including after membership expiry.

| Method and path | Behavior |
| --- | --- |
| GET /me/activity | Returns a page of the creator’s own current likes, follows and comments. |
| PUT /me/activity/read | Accepts `throughId` and returns the latest acknowledged event ID. |
| GET /me/saved | Returns `saved` in descending post ID order (newest UUIDv7 posts first). Accessible entries include `postId`, `username`, `visibility`, `caption` and an optional signed `thumbnail`. Deleted or inaccessible entries contain only a post ID. |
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
| Historical terminal decision (retired) | MODERATION#CLOSED | CASE#caseId#uuid |

Comment creation and removal update the post's `commentCount` in the same transaction. Bookmark resolution reads the metadata and current viewer entitlements before signing thumbnail URLs. No media URLs are persisted in bookmarks.

Withdrawing a comment by ID does not restore access. An unavailable post, unknown comment and someone else’s comment produce the same 404 response for a non-owner. Hidden and deleted posts require operator review. Deleting the post metadata does not delete the associated social records. Inactive authors’ comments are omitted from lists and can still count toward totals. There is no automatic expiry for the comment itself. A deleted comment’s retry receipt retains the two IDs until DynamoDB TTL removes the receipt, and cannot recreate the comment during that time.

## Creator activity

Each new like, follow or comment writes at most one inbox entry in the same transaction as the action. The actor’s own posts generate no entries. There is no backfill, polling loop or scheduled fanout. Inbox entries expire after 60 days using the existing `expiresAt` TTL in PostsTable. The watermark is one durable record per recipient.

The follow and like markers store their event ID. Unfollowing or unliking removes the matching event. A new follow gets a fresh ID. Comments use the same UUIDv7 for the comment and its event. The composer generates a fresh request UUID for each submission and reuses it after a dropped response. A receipt scoped to the submitting account is retained for at least 24 hours. Replaying the same request returns the original comment ID. Reusing a request UUID with a different post, different text or a since-deleted comment returns 409. The receipt stores no comment text.

`GET /me/activity` queries at most 24 inbox records newest first. Strongly consistent batch reads check the action marker, post ownership, publication status and actor identity. This limits reads to the current page and skips expired events even if TTL cleanup is delayed. A page can be empty and still have a `nextCursor`. The cursor supplies only a UUID suffix. Authentication always determines the recipient.

Each social event returns `id`, `kind` (`LIKE`, `FOLLOW` or `COMMENT`), `createdAt`, `read` and a public actor summary. Likes and comments also carry `postId`. The response excludes private user IDs, captions, post media and comment text. A profile picture, when available, uses a signed small avatar URL.

Use `GET /me/activity?notices=1` to include private `MODERATION` notices in the same feed. A web decision that affects content writes a notice to the affected author in the same transaction. A removed comment goes to the commenter. Other actions go to the post creator. A dismissal sends nothing. Notices follow the same 60-day expiry and read watermark. A notice has its own event ID, a separate case ID, action, rationale, time and target IDs. It has no actor, reporter or copy of the content. A restoration references the original case. Older clients omit notices.

Use `GET /me/activity?notices=only` for a dedicated view. A new decision writes a `NOTICE#<activityId>` pointer next to the recipient’s inbox entry with the same expiry. One consistent query reads up to 24 pointers. One batch fetches the current notices and read watermark. The service derives the recipient from authentication and rechecks each record. No social history, moderator audit, captions or media are loaded. Notices from before this lookup was introduced remain in **All** until expiry.

An affected author can use **Activity → Notices → Appeal decision** and choose **Insert case ID** in the private Help composer. This is a short-lived, same-tab option for the signed-in recipient. **Copy case ID** and manual paste remain available. The appeal opens with a blank message, keeps the reference out of browser history and sends it only if the author submits a message containing it.

Pass the newest seen event ID to `PUT /me/activity/read` as `{"throughId":"…"}`. The transaction checks that the event still exists in this recipient’s inbox and has not expired. It advances the read boundary by UUIDv7 order. Older or repeated requests return the existing boundary. If the event is gone, refresh the inbox after the 404 response.

## Report review

Reporting your own post, preview or comment returns the same 404 response as an unavailable target. Creators can still report other people’s comments on their posts.

For a locked post, **More options → Report preview** is available when the creator publishes a public line on a `FOLLOWERS` or `MEMBERS` post. Signing in is required. The server checks the stored preview independently of the request. The transaction requires a matching preview and audience, a `READY` post and an active creator. It never fetches the private caption or media. Reporting does not follow the creator, grant access, or send them an activity event.

An explicit post report requires access to the full post. For older clients that omit the target, the server chooses preview when one is visible and otherwise checks full access. The first open report from the same account for a post or preview keeps its original target and reason. Each comment has an independent report key.

### Reviewers

Use the web workspace for **all decisions**, including dismissals. Every action checks the moderator grant, conflicts of interest, target and reviewed revision. The decision and any required notice commit together. Reviewers do not need AWS credentials or direct table access.

An operator first [grants moderator access](MODERATOR-ACCESS.md) to an approved account. Sign in with a verified email and open **More → Moderation** or `/moderation/`. After a recent access change, wait up to a minute and reload to refresh the menu. The static page contains no report data.

1. Filter **Open reports** by type or reason. Each page reads at most 20 reports in target key order. A filtered or ineligible page can be empty while a next page is available.
2. Open one report. Read the current content, which may have changed since the report. Only full post reports and eligible hidden posts offer **Show media**. Media links expire in about five minutes. Use **Reload media** to request fresh links. A comment review shows only that comment. A preview review shows only the public line.
3. Select an action, choose a reason and confirm. Dismissing a report changes no content. Each decision closes one report. Other reports stay open. A missing or inactive target allows dismissal only. Older reports that do not distinguish the public preview from the full post allow only public preview inspection and dismissal. A new, explicit full-post report requires an eligible viewer.
4. Check **Decisions** for the latest eligible web actions. Paste an appeal reference into **Find by case ID** to look up one decision. Expand **Case details** to match a case, post, comment or linked restoration. Keep correspondence in the [support workflow](SUPPORT.md). Before sharing a result, have an authorized operator [verify the recipient](VERIFY-APPEAL.md).

| Action | Effect |
| --- | --- |
| Hide post | Withdraws the post from both indexes and blocks normal viewing. Existing signed links may work until expiry. The media remains stored. |
| Restore post | Reopens the matching web hide for inspection before a separate decision. Restoration requires the same hidden revision, publication date and audience and an active creator. A creator deletion prevents restoration. It preserves the original date and discovery eligibility. |
| Clear preview | Permanently removes the public line. The underlying post and audience are unchanged. |
| Remove comment | Permanently deletes the comment, updates the count and withdraws its matching notification in one transaction. |

If a review expires or the content changes, refresh and inspect it again. If a write loses its response, check **Decisions** and the current report before taking any further action. There is no automatic offline replay. Switching apps drops the open review and refreshes the list on return. An unattended review clears after 15 minutes without polling the API.

### Retired terminal workflow

The direct DynamoDB moderation tool has been removed. Revoke its old queue and decision permissions on any operator roles that still have them. Leave the deployed moderation service role intact. The separate access administration, support and appeal verification tools do not decide reports.

The old tool stored decisions under `CASE#` keys without an Activity notice or a reversible web case. These records stay outside **Decisions**. For an older incident, escalate through private support to the authorized operator who maintains the historical case log. Verify the affected account independently before disclosing a result. Never use a historical case ID as proof of ownership or promise an automatic restoration.

### Protected API

| Method and path | Accepted input |
| --- | --- |
| GET /moderation/reports | Optional `target`, `reason` and opaque `cursor` query parameters. |
| POST /moderation/review | Send `lookupCaseId` alone for a metadata lookup. For a separate inspection send either `reportToken` or a hidden post's `caseId`. Set `includeMedia: true` only after a reviewer requests the media. |
| POST /moderation/decisions | Latest `reviewToken`, `action`, `rationale` and `confirm: true`. |
| GET /moderation/decisions | Newest web decisions first. Pass the returned `nextCursor` as `cursor` for the next page. |

The API rechecks the current private grant, verified sign-in and active profile ownership. Reviewers cannot inspect their own reports, posts or current comments. A deleted comment can still have an open report, but no text or author is shown. References expire after 15 minutes and are scoped to the reviewer, grant and step. A transaction rechecks the grant, report and reviewed state. An inactive creator or comment author prevents destructive actions.

Decision records keep a private reviewer ID, target IDs, times, reason, rationale, reviewed state, per-case conflict markers and any linked case IDs. The browser receives neither reporter nor reviewer IDs. No decision copies captions, comments, media URLs or grant keys. Limit access to the database, set a retention policy and avoid logs of credentials, request bodies or media. Revocation prevents further authorized requests. It cannot recall material already viewed or signed.

Run `npm test`, `npm run test:e2e -- orbit/e2e/moderation.spec.ts`, the [DynamoDB Local transaction check](scripts/moderation-local.md) and the [iPhone Safari moderator fixture](../../e2e/ios/README.md#moderator-fixture) before a release. These checks use synthetic data.
