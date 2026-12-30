# Verify an appeal recipient

Use this check only for a specific, authorized [support request](SUPPORT.md). It answers whether the account that sent the request was the affected author on a web moderation decision. A match does not decide the appeal or change any records.

## Before the check

1. Obtain the internal account ID from the support record’s **Account** field through the approved private handoff. Ignore any account identifier supplied in customer text.
2. Obtain the moderation case ID copied from **Activity → Notices**. The support conversation ID, activity ID and post ID cannot substitute for that case ID.
3. Use a separate authorized operator role and a private, unrecorded terminal with debugging off. Keep this access separate from the web app, ordinary support staff and moderator access administration.
4. Independently confirm the short-lived role, AWS account, region and stack. Set `AWS_ACCOUNT_ID` to the 12-digit AWS account number and `AWS_REGION` to its deployment region. Set `USERS_TABLE_NAME` and `POSTS_TABLE_NAME` to the physical names from that same dev or prod stack.

## Run once from the repository root

```sh
node --import tsx orbit/packages/backend/src/ops/verify-appeal.ts
```

Check both displayed table ARNs. Type the exact stage, AWS account and region shown at the prompt. Enter the internal account ID and then the UUIDv7 moderation case ID at the separate prompts. Input is hidden. Press Enter at an empty prompt to stop. Keep identifiers out of command arguments, environment variables and logs.

- **Recipient verified.** Send only the match result back through the approved private process. A qualified reviewer can then assess the [moderation decision](SOCIAL.md).
- **Recipient not verified.** Withhold case details. This covers a mismatch, missing records, a dismissed or legacy report, and insufficient evidence of the reply author. Request clarification through the original support channel if appropriate.
- **Verification stopped.** No conclusion is available. Check the selected role and destination before trying again.

## Data boundary

The command requests one DynamoDB `TransactGetItems` snapshot with two projected reads. Limit access to the exact stage’s Users and Posts tables and the required keys and attributes. No support table, media, scans, queries, writes or grant changes are needed. This command neither provisions permissions nor checks an operator’s approval.

- The `USER#… / METADATA` reverse record must match the supplied internal account and contain a valid profile ID.
- The `MODERATION#CLOSED / REVIEW#…` record must match the case ID. Hiding or restoring a post and clearing a preview use the recorded creator profile. Removing a comment requires the matching case-specific reply author marker, including for a creator’s own reply. The check does not depend on the removed content or a retained notification.

Run the mock tests without credentials or a service connection.

```sh
node --import tsx --test orbit/packages/backend/src/ops/appeal-recipient.test.ts
```
