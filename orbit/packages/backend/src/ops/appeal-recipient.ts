import { TransactGetCommand, type TransactGetCommandOutput } from "@aws-sdk/lib-dynamodb";
import { isAccountId } from "../lib/account-mapping.js";
import { conflictMarker, publicDecision } from "../lib/moderation-queue.js";
import { caseKey } from "../lib/reports.js";

type Terminal = { print(line: string): void; ask(prompt: string): Promise<string> };
type Read = (command: TransactGetCommand) => Promise<Pick<TransactGetCommandOutput, "Responses">>;

export function options(args: string[], env: NodeJS.ProcessEnv, privateTerminal: boolean) {
  if (!privateTerminal || args.length) throw new Error("Use a private terminal without arguments.");
  const { AWS_ACCOUNT_ID: account, AWS_REGION: region, USERS_TABLE_NAME: users, POSTS_TABLE_NAME: posts } = env;
  const stage = users?.match(/^DigitalContentApp-(dev|prod)-UsersTable[A-Za-z0-9-]+$/)?.[1];
  if (!account || !/^\d{12}$/.test(account) || !region || !/^[a-z]{2}(?:-[a-z]+)+-[0-9]+$/.test(region) ||
      !stage || !posts?.match(/^DigitalContentApp-(dev|prod)-PostsTable[A-Za-z0-9-]+$/) ||
      !posts.startsWith("DigitalContentApp-" + stage + "-")) {
    throw new Error("Expected an account, region and matching physical Users and Posts tables.");
  }
  const prefix = `arn:aws:dynamodb:${region}:${account}:table/`;
  return { region, target: `${stage} ${account} ${region}`, users: prefix + users, posts: prefix + posts };
}

const reference = publicDecision.shape.caseId.lowercase();

function matches(row: Record<string, unknown> | undefined, caseId: string, profileId: string) {
  if (!row || row.caseId !== caseId || row.legacy !== undefined || !isAccountId(row.profileId, "p_")) {
    return false;
  }
  const { action, target, commentId, commentConflict, sourceCaseId, restoredByCaseId } = row;
  if (action === "remove-comment") {
    // profileId belongs to the parent post. Only this case's original reply
    // marker can establish who received the notice after deletion.
    return target === "comment" && commentId !== undefined &&
      publicDecision.shape.commentId.safeParse(commentId).success &&
      sourceCaseId === undefined && restoredByCaseId === undefined &&
      commentConflict === conflictMarker(caseId, profileId);
  }
  if (row.profileId !== profileId || commentId !== undefined || commentConflict !== undefined) return false;
  if (action === "restore-post") return target === "post" && restoredByCaseId === undefined &&
    sourceCaseId !== caseId && reference.safeParse(sourceCaseId).success;
  if (sourceCaseId !== undefined) return false;
  if (action === "hide-post") return target === "post" && (restoredByCaseId === undefined ||
    (restoredByCaseId !== caseId && reference.safeParse(restoredByCaseId).success));
  return action === "clear-preview" && target === "preview" && restoredByCaseId === undefined;
}

export async function verifyRecipient(
  read: Read, { target, users, posts }: ReturnType<typeof options>, terminal: Terminal
) {
  terminal.print(`Appeal recipient check · ${users} · ${posts}`);
  if (await terminal.ask("Type " + target + " to confirm. ") !== target) return;
  const userId = await terminal.ask("Internal account ID from the support record (Enter to cancel) ");
  if (!userId) return;
  const caseId = await terminal.ask("Moderation case ID from the notice (Enter to cancel) ");
  if (!caseId) return;
  let matched = false;
  if (isAccountId(userId, "u_") && reference.safeParse(caseId).success) {
    // One snapshot. Do not fetch messages, content, moderator identities,
    // reporter markers, Firebase identifiers or authorization records.
    const { Responses } = await read(new TransactGetCommand({ TransactItems: [
      { Get: {
        TableName: users, Key: { PK: "USER#" + userId, SK: "METADATA" },
        ProjectionExpression: "userId, profileId"
      } },
      { Get: {
        TableName: posts, Key: caseKey(caseId),
        ProjectionExpression: "caseId, profileId, #action, #target, #legacy, commentId, commentConflict, " +
          "sourceCaseId, restoredByCaseId",
        ExpressionAttributeNames: { "#action": "action", "#target": "target", "#legacy": "legacy" }
      } }
    ] }));
    const account = Responses?.[0]?.Item;
    matched = Responses?.length === 2 && account?.userId === userId && isAccountId(account.profileId, "p_") &&
      matches(Responses[1]?.Item, caseId, account.profileId);
  }
  terminal.print(matched ? "Recipient verified." : "Recipient not verified.");
}
