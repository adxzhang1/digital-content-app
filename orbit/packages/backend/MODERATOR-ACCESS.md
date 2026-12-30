# Moderator access

Only a trusted operator with a separate IAM role can change access. Use a private terminal on a trusted machine with terminal recording and SDK debugging off. Verify the person's identity and approved scope independently. Check the exact Firebase UID and verified email in the correct Firebase project. Handles and display names alone are insufficient.

From the repository root, use short-lived AWS credentials. Set `AWS_ACCOUNT_ID` to the approved 12-digit account, `AWS_REGION` to the deployment region, and `USERS_TABLE_NAME` and `PROFILES_TABLE_NAME` to the physical names of those two tables from the same dev or prod stack. Check the caller identity and table names before continuing.

Run one command at a time. Supply the Firebase UID only at the interactive prompt.

```sh
node --import tsx orbit/packages/backend/src/ops/moderator-access.ts status
node --import tsx orbit/packages/backend/src/ops/moderator-access.ts grant
node --import tsx orbit/packages/backend/src/ops/moderator-access.ts revoke
```

1. Confirm the stage, AWS account and region. Verify the returned account and profile IDs against the approval. Press Enter at a confirmation prompt to cancel.
2. For a grant, check the displayed handle and type the exact confirmation with the approved UID. The transaction requires a matching reverse account record, an active profile with that owner and handle, and no existing grant. A fresh 32-byte grant is generated privately.
3. Revocation requires the UID and internal account ID. It checks the exact grant observed, even if the profile is now suspended or missing. To rotate access, revoke first and grant again after review.
4. Recheck status after changes or an interrupted write. Record the operator, approval, account, environment, action and outcome in the restricted audit log. Never copy database rows, grant values, SDK traces or tokens into that log.

Status shows the stored grant only. Web access also requires a verified sign-in and current active profile ownership. The menu hint may lag changes by one minute. Every moderation request checks the current grant, and each decision checks it again at commit. Revocation does not remove information an operator already viewed.

## IAM scope

Restrict the operator role to the exact table ARNs. Status needs `dynamodb:GetItem` on `FIREBASE_UID#*` in UsersTable. Changes additionally need transactional `dynamodb:UpdateItem` on that partition, limited to the grant attribute and identity checks. Granting also requires `dynamodb:GetItem` and transactional `dynamodb:ConditionCheckItem` on `USER#*` in UsersTable and `PROFILE#*` in ProfilesTable. No scan, list, delete, post, support or media permissions are needed. Protect direct IAM access because the CLI prompts apply only to this workflow.

Apply `dynamodb:EnclosingOperation = TransactWriteItems` only to `UpdateItem`. Keep the partition restrictions on `ConditionCheckItem` and omit `EnclosingOperation` for that action. See the [DynamoDB action and condition reference](https://docs.aws.amazon.com/service-authorization/latest/reference/list_dynamodb.html).
