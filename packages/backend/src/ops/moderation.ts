import { randomUUID } from "node:crypto";
import {
  type DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand
} from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { activityIdPattern, inboxKey } from "../lib/activity.js";
import { publicPreviewOf } from "../lib/public-preview.js";
import { openReports as inbox, reportKey, reportReason } from "../lib/reports.js";

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const reportRow = z.object({
  SK: z.string(),
  postId: id,
  profileId: id,
  reporterId: id,
  createdAt: z.iso.datetime(),
  reason: reportReason,
  commentId: id.optional()
}).refine(row => row.SK === reportKey(row.postId, row.reporterId, row.commentId).SK);

const commentRow = z.object({
  commentId: id, profileId: id, createdAt: z.iso.datetime(), body: z.string().min(1).max(500)
});

const postRow = z.object({
  postId: id,
  profileId: id,
  status: z.enum(["READY", "DELETED", "HIDDEN"]),
  version: z.number().int().nonnegative().optional(),
  createdAt: z.iso.datetime(),
  visibility: z.string().optional(),
  publicPreview: z.string().optional(),
  caption: z.string().optional()
});

type Report = z.infer<typeof reportRow>;
type Post = z.infer<typeof postRow>;
type Comment = z.infer<typeof commentRow>;
type Decision = "resolve" | "hide-post" | "remove-comment";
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
      ProjectionExpression: "SK, postId, profileId, reporterId, createdAt, #reason, commentId",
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
      terminal.print(`${index + 1}. ${report.createdAt}  ${report.reason}  ${report.postId}` +
        (report.commentId ? "  comment " + report.commentId : ""));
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
  const previewGuard = report.commentId ? "" : post.publicPreview === undefined
    ? " AND attribute_not_exists(publicPreview)" : " AND publicPreview = :preview";
  return {
    TableName, Key,
    ConditionExpression:
      "postId = :post AND profileId = :profile AND createdAt = :created AND #status = :status AND " +
      (post.version === undefined ? "attribute_not_exists(#version)" : "#version = :version") + previewGuard,
    ExpressionAttributeNames: { "#status": "status", "#version": "version" },
    ExpressionAttributeValues: {
      ":post": report.postId, ":profile": report.profileId, ":status": post.status,
      ":created": post.createdAt, ...(post.version !== undefined && { ":version": post.version }),
      ...(!report.commentId && post.publicPreview !== undefined && { ":preview": post.publicPreview })
    }
  };
}

function commentActions(TableName: string, report: Report, comment: Comment | undefined, remove: boolean) {
  if (!report.commentId) return [];
  const Key = { PK: "POST#" + report.postId, SK: "COMMENT#" + report.commentId };
  if (!comment) {
    if (remove) throw new Error("Comment unavailable");
    return [{ ConditionCheck: { TableName, Key, ConditionExpression: "attribute_not_exists(PK)" } }];
  }
  const guard = {
    TableName, Key,
    ConditionExpression: "commentId = :id AND profileId = :author AND createdAt = :created AND #body = :text",
    ExpressionAttributeNames: { "#body": "body" },
    ExpressionAttributeValues: {
      ":id": report.commentId, ":author": comment.profileId,
      ":created": comment.createdAt, ":text": comment.body
    }
  };
  if (!remove) return [{ ConditionCheck: guard }];
  // Self comments have no notification. The matching event may also
  // already have expired. Never remove an unrelated inbox entry.
  const notification = comment.profileId !== report.profileId && activityIdPattern.test(report.commentId)
    ? [{ Delete: {
        TableName, Key: inboxKey(report.profileId, report.commentId),
        ConditionExpression: "attribute_not_exists(PK) OR " +
          "(#kind = :comment AND postId = :post AND actorProfileId = :author)",
        ExpressionAttributeNames: { "#kind": "kind" },
        ExpressionAttributeValues: {
          ":comment": "COMMENT", ":post": report.postId, ":author": comment.profileId
        }
      } }]
    : [];
  return [{ Delete: guard }, ...notification];
}

function decide(
  TableName: string,
  report: Report,
  post: Post | undefined,
  comment: Comment | undefined,
  operation: Decision,
  caseId: string
) {
  const now = new Date().toISOString();
  const guard = postGuard(TableName, report, post);
  if (operation !== "resolve" &&
      (post?.status !== "READY" || Boolean(report.commentId) !== (operation === "remove-comment"))) {
    throw new Error("Decision does not match the selected report");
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
          "AND createdAt = :created AND #reason = :reason AND " +
          (report.commentId ? "commentId = :comment" : "attribute_not_exists(commentId)"),
        ExpressionAttributeNames: { "#reason": "reason" },
        ExpressionAttributeValues: {
          ":post": report.postId, ":profile": report.profileId, ":reporter": report.reporterId,
          ":created": report.createdAt, ":reason": report.reason,
          ...(report.commentId && { ":comment": report.commentId })
        }
      } },
      { Put: {
        TableName,
        Item: {
          PK: "MODERATION#CLOSED", SK: `CASE#${caseId}#${randomUUID()}`,
          postId: report.postId, reason: report.reason, reportedAt: report.createdAt,
          ...(report.commentId && { commentId: report.commentId }),
          reviewedStatus: post?.status ?? "MISSING", decision: operation, decidedAt: now,
          ...(post?.version !== undefined && { reviewedVersion: post.version })
        },
        ConditionExpression: "attribute_not_exists(PK)"
      } },
      operation === "resolve" ? { ConditionCheck: guard } : operation === "remove-comment" ? { Update: {
        ...guard,
        ConditionExpression: guard.ConditionExpression + " AND commentCount >= :one",
        UpdateExpression: "ADD commentCount :delta",
        ExpressionAttributeValues: { ...guard.ExpressionAttributeValues, ":one": 1, ":delta": -1 }
      } } : { Update: {
        ...guard,
        UpdateExpression:
          "SET #status = :hidden, updatedAt = :now, #version = if_not_exists(#version, :zero) + :one " +
          "REMOVE GSI1PK, GSI1SK, GSI2PK, GSI2SK",
        ExpressionAttributeValues: {
          ...guard.ExpressionAttributeValues,
          ":hidden": "HIDDEN", ":now": now, ":zero": 0, ":one": 1
        }
      } },
      ...commentActions(TableName, report, comment, operation === "remove-comment")
    ]
  });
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
  if ((operation === "remove-comment" && !report.commentId) || (operation === "hide-post" && report.commentId)) {
    terminal.print("That action does not match the report type. No changes made.");
    return;
  }

  const { Item } = await db.send(new GetCommand({
    TableName: table,
    Key: { PK: "POST#" + report.postId, SK: "METADATA" },
    ConsistentRead: true,
    ProjectionExpression: "postId, profileId, createdAt, #status, #version" +
      (report.commentId ? "" : ", caption, #visibility, publicPreview"),
    ExpressionAttributeNames: {
      "#status": "status", "#version": "version",
      ...(!report.commentId && { "#visibility": "visibility" })
    }
  }));
  const post = Item && postRow.parse(Item);
  if (post && (post.postId !== report.postId || post.profileId !== report.profileId)) {
    throw new Error("Unexpected post owner");
  }
  terminal.print(`Selected ${report.postId}   ${report.reason}   ${post?.status ?? "MISSING"}`);
  if (operation !== "resolve" && post?.status !== "READY") {
    terminal.print("The post is unavailable. No changes made.");
    return;
  }
  let comment: Comment | undefined;
  if (report.commentId) {
    const response = await db.send(new GetCommand({
      TableName: table, ConsistentRead: true,
      Key: { PK: "POST#" + report.postId, SK: "COMMENT#" + report.commentId },
      ProjectionExpression: "commentId, profileId, createdAt, #body",
      ExpressionAttributeNames: { "#body": "body" }
    }));
    comment = response.Item && commentRow.parse(response.Item);
    if (comment && comment.commentId !== report.commentId) throw new Error("Unexpected comment");
    terminal.print("Comment " + report.commentId + (comment ? " " + terminalText(comment.body) : " unavailable"));
    if (!comment && operation === "remove-comment") {
      terminal.print("No changes made. Use resolve to close a stale report.");
      return;
    }
  } else if (post) {
    const preview = publicPreviewOf(post);
    if (preview) terminal.print("Public preview " + terminalText(preview));
    if (post.caption) terminal.print("Caption " + terminalText(post.caption));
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
  await db.send(decide(table, report, post, comment, operation, caseId));
  terminal.print("Decision recorded.");
}
