import { randomUUID } from "node:crypto";
import {
  type DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand
} from "@aws-sdk/lib-dynamodb";
import { z } from "zod";

const inbox = "MODERATION#OPEN";
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const reportRow = z.object({
  SK: z.string(),
  postId: id,
  profileId: id,
  reporterId: id,
  createdAt: z.iso.datetime(),
  reason: z.enum(["spam", "harassment", "unsafe", "rights", "other"])
}).refine(row => row.SK === `POST#${row.postId}#USER#${row.reporterId}`);

const postRow = z.object({
  postId: id,
  profileId: id,
  status: z.enum(["READY", "DELETED", "HIDDEN"]),
  version: z.number().int().nonnegative().optional(),
  createdAt: z.iso.datetime(),
  caption: z.string().optional()
});

type Report = z.infer<typeof reportRow>;
type Post = z.infer<typeof postRow>;
type Decision = "resolve" | "hide-post";
type Terminal = { print(line: string): void; ask(prompt: string): Promise<string> };

export function settings(args: string[], env: NodeJS.ProcessEnv, interactive: boolean) {
  if (!interactive) throw new Error("Private terminal required");
  if (args.length > 1) throw new Error("Expected one operation");
  const operation = z.enum(["list", "resolve", "hide-post"]).parse(args[0] ?? "list");
  const table = z.string().regex(/^[a-zA-Z0-9._-]{3,255}$/).parse(env.POSTS_TABLE_NAME);
  const region = z.string().regex(/^[a-z]{2}(?:-[a-z]+)+-[0-9]+$/).parse(env.AWS_REGION);
  return { operation, table, region };
}

// Neither the reporter ID nor the underlying sort key leaves the process.
// An ordinal identifies a report only within the current interactive page.
async function chooseReport(
  db: DynamoDBDocumentClient,
  TableName: string,
  allowSelection: boolean,
  terminal: Terminal
): Promise<Report | undefined> {
  let cursor: Record<string, unknown> | undefined;
  do {
    const result = await db.send(new QueryCommand({
      TableName,
      ConsistentRead: true,
      KeyConditionExpression: "PK = :open",
      ExpressionAttributeValues: { ":open": inbox },
      ProjectionExpression: "SK, postId, profileId, reporterId, createdAt, #reason",
      ExpressionAttributeNames: { "#reason": "reason" },
      ExclusiveStartKey: cursor,
      Limit: 20
    }));
    const reports = reportRow.array().parse(result.Items ?? []);
    if (!reports.length) {
      terminal.print("No further open reports.");
      return;
    }
    reports.forEach((report, index) => {
      terminal.print(`${index + 1}. ${report.createdAt}  ${report.reason}  ${report.postId}`);
    });
    cursor = result.LastEvaluatedKey;
    if (!cursor && !allowSelection) return;
    const choice = await terminal.ask(
      (allowSelection ? "Select one report number. " : "") +
      (cursor ? "Type n for the next page. " : "") + "Enter to exit > "
    );
    if (cursor && choice === "n") continue;
    if (!choice) return;
    const selected = reports.find((_, index) => choice === String(index + 1));
    if (!allowSelection || !selected) throw new Error("Invalid selection");
    return selected;
  } while (cursor);
}

function postGuard(TableName: string, report: Report, post: Post | undefined) {
  const Key = { PK: "POST#" + report.postId, SK: "METADATA" };
  if (!post) return { TableName, Key, ConditionExpression: "attribute_not_exists(PK)" };
  return {
    TableName, Key,
    ConditionExpression:
      "postId = :post AND profileId = :profile AND createdAt = :created AND #status = :status AND " +
      (post.version === undefined ? "attribute_not_exists(#version)" : "#version = :version"),
    ExpressionAttributeNames: { "#status": "status", "#version": "version" },
    ExpressionAttributeValues: {
      ":post": report.postId, ":profile": report.profileId, ":status": post.status,
      ":created": post.createdAt, ...(post.version !== undefined && { ":version": post.version })
    }
  };
}

function decide(
  TableName: string,
  report: Report,
  post: Post | undefined,
  operation: Decision,
  caseId: string
) {
  const now = new Date().toISOString();
  const guard = postGuard(TableName, report, post);
  if (operation === "hide-post" && post?.status !== "READY") {
    throw new Error("Only published posts can be hidden");
  }

  // Never remove the open record unless the decision is durable and the
  // post is still in the exact state the moderator reviewed.
  return new TransactWriteCommand({
    TransactItems: [
      { Delete: {
        TableName,
        Key: { PK: inbox, SK: report.SK },
        ConditionExpression:
          "postId = :post AND profileId = :profile AND reporterId = :reporter " +
          "AND createdAt = :created AND #reason = :reason",
        ExpressionAttributeNames: { "#reason": "reason" },
        ExpressionAttributeValues: {
          ":post": report.postId, ":profile": report.profileId, ":reporter": report.reporterId,
          ":created": report.createdAt, ":reason": report.reason
        }
      } },
      { Put: {
        TableName,
        Item: {
          PK: "MODERATION#CLOSED", SK: `CASE#${caseId}#${randomUUID()}`,
          postId: report.postId, reason: report.reason, reportedAt: report.createdAt,
          reviewedStatus: post?.status ?? "MISSING", decision: operation, decidedAt: now,
          ...(post?.version !== undefined && { reviewedVersion: post.version })
        },
        ConditionExpression: "attribute_not_exists(PK)"
      } },
      operation === "resolve" ? { ConditionCheck: guard } : { Update: {
        ...guard,
        UpdateExpression:
          "SET #status = :hidden, updatedAt = :now, #version = if_not_exists(#version, :zero) + :one " +
          "REMOVE GSI1PK, GSI1SK, GSI2PK, GSI2SK",
        ExpressionAttributeValues: {
          ...guard.ExpressionAttributeValues,
          ":hidden": "HIDDEN", ":now": now, ":zero": 0, ":one": 1
        }
      } }
    ]
  });
}

export async function review(
  db: DynamoDBDocumentClient,
  { operation, table, region }: ReturnType<typeof settings>,
  terminal: Terminal
) {
  terminal.print(`Moderation inbox   ${region}   ${table}   ${operation}`);
  const report = await chooseReport(db, table, operation !== "list", terminal);
  if (!report || operation === "list") return;

  const { Item } = await db.send(new GetCommand({
    TableName: table,
    Key: { PK: "POST#" + report.postId, SK: "METADATA" },
    ConsistentRead: true,
    ProjectionExpression: "postId, profileId, createdAt, #status, #version, caption",
    ExpressionAttributeNames: { "#status": "status", "#version": "version" }
  }));
  const post = Item && postRow.parse(Item);
  if (post && (post.postId !== report.postId || post.profileId !== report.profileId)) {
    throw new Error("Unexpected post owner");
  }
  terminal.print(`Selected ${report.postId}   ${report.reason}   ${post?.status ?? "MISSING"}`);
  if (operation === "hide-post" && post?.status !== "READY") {
    terminal.print("Only a published post can be hidden. No changes made.");
    return;
  }
  if (post?.caption) {
    // Treat every character from user content as untrusted terminal input.
    terminal.print("Caption " + JSON.stringify(post.caption.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ")));
  }
  const caseId = await terminal.ask("Internal case ID, or Enter to cancel > ");
  if (!caseId) return;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(caseId)) throw new Error("Invalid case ID");
  const confirm = `${operation} ${report.postId}`;
  terminal.print(operation === "resolve"
    ? "This closes the selected report and leaves the post unchanged."
    : "This hides the post for everyone and closes the selected report.");
  if (await terminal.ask(`Type "${confirm}" to confirm > `) !== confirm) {
    terminal.print("Cancelled. No changes made.");
    return;
  }
  await db.send(decide(table, report, post, operation, caseId));
  terminal.print("Decision recorded.");
}
