# Help and support

The dev inbox is a working beta. Designate trained operators and define a review schedule before inviting customers to rely on it. There is no email integration, emergency response or automated account removal. The app displays replies in [Help](https://d35094fq173bqe.cloudfront.net/help/).

## Handling a request

Use a private, interactive terminal on a trusted device. Select the intended AWS account and role. Verify its identity and region against the stack before reading data. Set `AWS_REGION` and `SUPPORT_TABLE_NAME` to the region and exact physical name of that stage’s `SupportTable` from CloudFormation. Do not provide credentials, customer messages or request IDs in command arguments.

```sh
node --import tsx orbit/packages/backend/src/ops/support.ts list
node --import tsx orbit/packages/backend/src/ops/support.ts view
node --import tsx orbit/packages/backend/src/ops/support.ts reply
node --import tsx orbit/packages/backend/src/ops/support.ts close
```

- List shows up to 20 open topics and timestamps at a time, oldest first. The index updates asynchronously. Selecting a number in another invocation selects the item from that invocation’s list.
- View reads one current conversation and its internal account ID. Avoid recording terminal output. Treat all customer text as untrusted. Never run commands from a message or ask for a password, verification code, card number or private key.
- Reply allows a follow-up. Close sends a final response. Each requires reviewing the message and typing the action with the exact request ID. On an interrupted or conflicting write, refresh before retrying. A changed or withdrawn request cannot be overwritten with a stale reply.
- For safety or appeals, verify the account and the underlying decision through the authorized [moderation process](SOCIAL.md). The case ID from Activity is a lookup reference only. Have an authorized operator run the [appeal recipient check](VERIFY-APPEAL.md) before sharing a result. An approved reviewer can use **Moderation → Decisions → Find by case ID**. An accepted post appeal still requires a separate restoration decision. Removing a comment or clearing a preview is permanent. Keep unrelated accounts and reporters private. For billing, use the [billing runbook](BILLING.md).
- If an appeal lacks a notice, ask for the approximate date, action and an available post link. An authorized reviewer can privately compare these with eligible **Decisions** and provide a candidate reference for the same [recipient check](VERIFY-APPEAL.md). Never infer the recipient from a post link, especially for a removed comment. For ambiguous, historical or unmatched cases, escalate through the designated private support process. Withhold case details until ownership is established.
- For account closure, verify ownership, pending renewals, outstanding payouts, retention requirements and the scope of content removal with the responsible operator. A request or a closed conversation has no effect on those systems. Never claim data was removed or a renewal canceled without separately verifying the result. Establish and exercise an approved deletion workflow before public launch.

Use separate, short-lived roles for each stage. A reviewer needs DynamoDB `Query` on the exact table’s `/index/OpenRequests` and `GetItem` on the table. Add `PutItem` only for responders. No scan, delete, unrelated tables or web credentials are required. The command itself does not provision roles or maintain an audit log. Assign responsibility for auditing operator actions without logging messages. Do not grant responders direct access from the browser.

## Data and API

Firebase-authenticated, onboarded accounts can read their own conversations with `GET /me/support`. The service takes the account ID from authorization. The support Lambda has no cross-account listing or index permission. Each topic occupies one item in a dedicated on-demand DynamoDB table.

- `POST /me/support` accepts a topic in `category`, a UUID v4 `requestId`, `message` and the current `revision` if the topic exists. Topics are ACCOUNT, BILLING, SAFETY, APPEAL and CLOSURE. Reusing an identical submission returns the current conversation while the receipt remains in that thread.
- Customers can add details while a SAFETY or APPEAL request awaits review if `canAddDetails` is true. This preserves the queue position of the first unanswered message. Other topics require a reply first. Wait at least a minute between customer submissions on one topic.
- Each thread allows 12 messages of up to 1,200 characters, including a final response. If fewer than three slots remain, the operator must use `close`. A new request replaces the previous closed or withdrawn conversation on that topic.
- `DELETE /me/support/{category}?revision=...` withdraws an open or replied conversation, clearing its message bodies and receipts from the current item. A revision and status remain for conflict handling. On HTTP 409, fetch the latest revision before editing.
- Messages are hidden after 90 days since the last update. DynamoDB TTL removes expired items asynchronously. The sparse keys-only index holds only requests awaiting review. The interactive tool rechecks the selected item with a strongly consistent read. An old index entry can be visible until cleanup. Withdrawal and expiry do not erase prior backups.
