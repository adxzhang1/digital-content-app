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

Comment creation and removal update the post's `commentCount` in the same transaction. Bookmark resolution reads the metadata and current viewer entitlements before signing thumbnail URLs. No media URLs are persisted in bookmarks.

## Report review

The moderation inbox is an internal DynamoDB queue. Assign a reviewer before launch. Use a restricted operator role to query the `MODERATION#OPEN` partition in PostsTable and paginate using DynamoDB's last evaluated key. Reviewers can look up the referenced post by ID. Records include the reporter ID, which must stay private. Repeated reports from the same viewer about an open post preserve the first reason.

There is no automated removal or operator console. The operator must investigate each report, take appropriate moderation action, record the decision in the organization's restricted case log, and close the report according to the applicable retention policy. Removing the queue entry alone does not hide a post.
