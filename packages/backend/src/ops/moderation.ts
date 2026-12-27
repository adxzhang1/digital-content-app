import { randomUUID } from "node:crypto";
import { type DynamoDBDocumentClient, QueryCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { decisionItems, readReview, reportRow, type Report } from "../lib/moderation.js";
import { publicPreviewOf } from "../lib/public-preview.js";
import { openReports as inbox } from "../lib/reports.js";

type Terminal = { print(line: string): void; ask(prompt: string): Promise<string> };

export function settings(args: string[], env: NodeJS.ProcessEnv, interactive: boolean) {
  if (!interactive) throw new Error("Private terminal required");
  if (args.length > 1) throw new Error("Expected one operation");
  const operation = z.enum(["list", "resolve", "hide-post", "remove-comment"]).parse(args[0] ?? "list");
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
      ProjectionExpression: "SK, postId, profileId, reporterId, createdAt, #reason, commentId, #target",
      ExpressionAttributeNames: { "#reason": "reason", "#target": "target" },
      ExclusiveStartKey: cursor,
      Limit: 20
    }));
    const reports = reportRow.array().parse(result.Items ?? []);
    if (!reports.length) {
      terminal.print("No further open reports.");
      return;
    }
    reports.forEach((report, index) => {
      terminal.print(`${index + 1}. ${report.createdAt}  ${report.reason}  ${report.postId}` +
        (report.commentId ? "  comment " + report.commentId : report.target === "preview" ? "  preview" : ""));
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

// Treat every character from user content as untrusted terminal input.
function terminalText(text: string) {
  return JSON.stringify(text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " "));
}

export async function review(
  db: DynamoDBDocumentClient,
  { operation, table, region }: ReturnType<typeof settings>,
  terminal: Terminal
) {
  terminal.print(`Moderation inbox   ${region}   ${table}   ${operation}`);
  const report = await chooseReport(db, table, operation !== "list", terminal);
  if (!report || operation === "list") return;
  if ((operation === "remove-comment" && !report.commentId) ||
      (operation === "hide-post" && (report.commentId || report.target === "preview"))) {
    terminal.print("That action does not match the report type. No changes made.");
    return;
  }

  const reviewed = await readReview(db, table, report);
  const { post, comment } = reviewed;
  terminal.print(`Selected ${report.postId}   ${report.reason}   ${post?.status ?? "MISSING"}`);
  if (operation !== "resolve" && post?.status !== "READY") {
    terminal.print("The post is unavailable. No changes made.");
    return;
  }
  if (report.commentId) {
    terminal.print("Comment " + report.commentId + (comment ? " " + terminalText(comment.body) : " unavailable"));
    if (!comment && operation === "remove-comment") {
      terminal.print("No changes made. Use resolve to close a stale report.");
      return;
    }
  } else if (post) {
    const preview = publicPreviewOf(post);
    if (preview) terminal.print("Public preview " + terminalText(preview));
    if (report.target !== "preview" && post.caption) terminal.print("Caption " + terminalText(post.caption));
  }
  const caseId = await terminal.ask("Internal case ID, or Enter to cancel > ");
  if (!caseId) return;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(caseId)) throw new Error("Invalid case ID");
  const confirm = `${operation} ${report.commentId ?? report.postId}`;
  terminal.print(operation === "resolve"
    ? "This closes the selected report and leaves the content unchanged."
    : operation === "remove-comment"
    ? "This permanently removes this comment and closes the selected report."
    : "This hides the post for everyone and closes the selected report.");
  if (await terminal.ask(`Type "${confirm}" to confirm > `) !== confirm) {
    terminal.print("Cancelled. No changes made.");
    return;
  }
  const now = new Date().toISOString();
  const archive = {
    PK: "MODERATION#CLOSED", SK: `CASE#${caseId}#${randomUUID()}`,
    postId: report.postId, reason: report.reason, reportedAt: report.createdAt,
    ...(report.commentId && { commentId: report.commentId }),
    ...(report.target && { target: report.target }),
    reviewedStatus: post?.status ?? "MISSING", decision: operation, decidedAt: now,
    ...(post?.version !== undefined && { reviewedVersion: post.version })
  };
  await db.send(new TransactWriteCommand({
    TransactItems: decisionItems(table, report, reviewed, operation, archive, now)
  }));
  terminal.print("Decision recorded.");
}
