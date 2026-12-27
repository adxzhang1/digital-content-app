# Social interactions

All social endpoints require a Firebase token and completed account setup. The requester must currently have access to a published post to comment, report, or add a bookmark. A user can always inspect and remove their own bookmarks, including after membership expiry.

| Method and path | Behavior |
| --- | --- |
| GET /me/saved | Returns `saved` in descending post ID order (newest UUIDv7 posts first). Deleted or inaccessible entries contain only a post ID. |
| GET, PUT, DELETE /posts/{postId}/saved | Returns, sets or clears the viewer's `saved` flag. |
| GET /posts/{postId}/comments | Returns `comments` with current author names and viewer-specific `canDelete`, newest first. |
| POST /posts/{postId}/comments | Accepts `body` with 1 to 500 characters. Limited to one comment per account per two seconds. |
| DELETE /posts/{postId}/comments/{commentId} | Allows the comment author or post owner to delete a comment. |
| POST /posts/{postId}/reports | Accepts a `reason` of `spam`, `harassment`, `unsafe`, `rights` or `other`. |

List requests return at most 24 items. Pass `nextCursor` back as `?cursor=…` to continue within the same list.

## PostsTable

| Record | PK | SK |
| --- | --- | --- |
| Bookmark | USER#userId | SAVED#postId |
| Comment | POST#postId | COMMENT#commentId |
| Rate limit | USER#userId | LAST_COMMENT |
| Open report | MODERATION#OPEN | POST#postId#USER#userId |
| Decision | MODERATION#CLOSED | CASE#caseId#uuid |

Comment creation and removal update the post's `commentCount` in the same transaction. Bookmark resolution reads the metadata and current viewer entitlements before signing thumbnail URLs. No media URLs are persisted in bookmarks.

## Report review

Assign a reviewer before launch. The operator CLI uses the AWS SDK's normal credential provider chain. Run from the repository root in a private terminal after signing in to the appropriate AWS profile. Set `POSTS_TABLE_NAME` to the **physical name** of the stack's PostsTable. Check the target account, region and table before reviewing reports.

```sh
export AWS_PROFILE=orbit-reviewer
export AWS_REGION=us-west-2
export POSTS_TABLE_NAME=replace-with-the-actual-table-name
node --import tsx packages/backend/src/ops/moderate.ts
```

The default `list` operation reads up to 20 open reports in key order. Type `n` when prompted to load the next page. Press Enter to stop. The list shows the post ID, report time and reason. Repeated reports from a viewer preserve their first reason while that report is open.

### Decide one report

Investigate the post with authorized review tools and record the reviewer and rationale in a restricted case log. The CLI displays a caption for the selected post. It does not retrieve media, grant membership, sign URLs, or reveal reporter IDs. Avoid recording terminal sessions. Both input and output must be interactive.

Run **one** of these commands depending on the outcome.

```sh
node --import tsx packages/backend/src/ops/moderate.ts resolve
node --import tsx packages/backend/src/ops/moderate.ts hide-post
```

1. Select the report by number from the current page. Review the post ID, status, reason and caption.
2. Enter a non-sensitive internal case ID of up to 64 letters, digits, underscores or hyphens.
3. Enter the full confirmation shown in the terminal. Press Enter without confirming to cancel.

`resolve` closes just this report without changing the post. `hide-post` changes a published post to `HIDDEN` and removes it from both profile and discovery indexes. Other open reports remain in the inbox. No files are deleted. Existing signed media URLs may continue to work until expiry. Urgent media revocation and any later restoration require separate operations review.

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

Use the [DynamoDB transaction IAM guidance](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis-iam.html) to constrain the write and condition-check permissions to `dynamodb:EnclosingOperation = TransactWriteItems`. Review the actual policy before use. The CLI's prompts only protect this workflow. The role's grants also determine which direct AWS operations an operator can perform.

### Local tests

```sh
node --import tsx --test packages/backend/src/ops/moderation.test.ts
```

Tests use an in-process mock of the document client. They require no credentials and make no AWS requests.
