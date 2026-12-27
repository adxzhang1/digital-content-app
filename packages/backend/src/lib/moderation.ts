import {
  type DynamoDBDocumentClient, GetCommand, type TransactWriteCommandInput
} from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { activityIdPattern, inboxKey } from "./activity.js";
import { publicPreviewOf } from "./public-preview.js";
import { openReports, reportKey, reportReason } from "./reports.js";

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const targetRow = z.object({
  postId: id,
  profileId: id,
  commentId: id.optional(),
  target: z.enum(["post", "comment", "preview"]).optional()
});
export type ReviewTarget = z.infer<typeof targetRow>;
const validTarget = (row: ReviewTarget) => !row.target || (row.target === "comment") === Boolean(row.commentId);
const reviewTarget = targetRow.refine(validTarget);
export const reportRow = targetRow.extend({
  SK: z.string(),
  reporterId: id,
  createdAt: z.iso.datetime(),
  reason: reportReason
}).refine(validTarget).refine(row => row.SK === reportKey(row.postId, row.reporterId, row.commentId).SK);

const commentRow = z.object({
  commentId: id, profileId: id, createdAt: z.iso.datetime(), body: z.string().min(1).max(500)
});

const metadata = z.object({
  postId: id,
  profileId: id,
  status: z.enum(["READY", "DELETED", "HIDDEN"]),
  version: z.number().int().nonnegative().optional(),
  createdAt: z.iso.datetime()
});
const previewRow = metadata.extend({ visibility: z.string().optional(), publicPreview: z.string().optional() });
const postRow = previewRow.extend({ caption: z.string().optional() });
const mediaRow = postRow.extend({ media: z.array(z.record(z.string(), z.unknown())).optional() });

export type Report = z.infer<typeof reportRow>;
export type Post = z.infer<typeof mediaRow>;
export type Comment = z.infer<typeof commentRow>;
export type Reviewed = { post?: Post; comment?: Comment };
export type Decision = "resolve" | "hide-post" | "remove-comment" | "clear-preview";
type Items = NonNullable<TransactWriteCommandInput["TransactItems"]>;

// Legacy post reports may refer only to the preview. Web reviewers must
// neither read the restricted caption nor test its value in a transaction.
export function webTarget(row: ReviewTarget): ReviewTarget {
  return row.target || row.commentId ? row : { ...row, target: "preview" };
}

function checkOwner(report: ReviewTarget, post: Post) {
  if (post.postId !== report.postId || post.profileId !== report.profileId) {
    throw new Error("Unexpected post owner");
  }
}

export async function readReview(
  db: DynamoDBDocumentClient, table: string, report: Report, includeMedia = false
): Promise<Reviewed> {
  return readTarget(db, table, reportRow.parse(report), includeMedia);
}

export async function readTarget(
  db: DynamoDBDocumentClient, table: string, target: ReviewTarget, includeMedia = false
): Promise<Reviewed> {
  const report = reviewTarget.parse(target);
  const PK = "POST#" + report.postId;
  const previewOnly = report.target === "preview";
  const media = report.target === "post" && includeMedia;
  // Constrain the read and parse only the same fields. A report about the
  // public preview never authorizes reading a restricted caption or media.
  const schema = report.commentId ? metadata : previewOnly ? previewRow : media ? mediaRow : postRow;
  const { Item } = await db.send(new GetCommand({
    TableName: table, ConsistentRead: true, Key: { PK, SK: "METADATA" },
    ProjectionExpression: "postId, profileId, createdAt, #status, #version" +
      (report.commentId ? "" : ", #visibility, publicPreview") +
      (report.commentId || previewOnly ? "" : ", caption") +
      (media ? ", #media" : ""),
    ExpressionAttributeNames: {
      "#status": "status", "#version": "version",
      ...(!report.commentId && { "#visibility": "visibility" }),
      ...(media && { "#media": "media" })
    }
  }));
  const post = Item && schema.parse(Item);
  if (post) checkOwner(report, post);
  if (!report.commentId) return { post };

  const result = await db.send(new GetCommand({
    TableName: table, ConsistentRead: true, Key: { PK, SK: "COMMENT#" + report.commentId },
    ProjectionExpression: "commentId, profileId, createdAt, #body",
    ExpressionAttributeNames: { "#body": "body" }
  }));
  const comment = result.Item && commentRow.parse(result.Item);
  if (comment && comment.commentId !== report.commentId) throw new Error("Unexpected comment");
  return { post, comment };
}

export function postGuard(TableName: string, report: ReviewTarget, post: Post | undefined) {
  reviewTarget.parse(report);
  const Key = { PK: "POST#" + report.postId, SK: "METADATA" };
  if (!post) return { TableName, Key, ConditionExpression: "attribute_not_exists(PK)" };
  checkOwner(report, post);
  const names: Record<string, string> = { "#status": "status", "#version": "version" };
  const values: Record<string, unknown> = {
    ":post": report.postId, ":profile": report.profileId, ":status": post.status, ":created": post.createdAt
  };
  const checks = ["postId = :post", "profileId = :profile", "createdAt = :created", "#status = :status"];
  function match(name: string, token: string, value: unknown) {
    if (value === undefined) {
      checks.push("attribute_not_exists(" + name + ")");
    } else {
      checks.push(name + " = " + token);
      values[token] = value;
    }
  }
  match("#version", ":version", post.version);
  if (!report.commentId && report.target !== "comment") {
    names["#visibility"] = "visibility";
    match("#visibility", ":visibility", post.visibility);
    match("publicPreview", ":preview", post.publicPreview);
    if (report.target !== "preview") {
      match("caption", ":caption", post.caption);
      if (post.media !== undefined) {
        names["#media"] = "media";
        match("#media", ":media", post.media);
      }
    }
  }
  return {
    TableName, Key, ConditionExpression: checks.join(" AND "),
    ExpressionAttributeNames: names, ExpressionAttributeValues: values
  };
}

function commentActions(TableName: string, report: Report, comment: Comment | undefined, remove: boolean) {
  if (!report.commentId) return [];
  const Key = { PK: "POST#" + report.postId, SK: "COMMENT#" + report.commentId };
  if (!comment) {
    if (remove) throw new Error("Comment unavailable");
    return [{ ConditionCheck: { TableName, Key, ConditionExpression: "attribute_not_exists(PK)" } }];
  }
  if (comment.commentId !== report.commentId) throw new Error("Unexpected comment");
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

function postAction(
  table: string, report: Report, post: Post | undefined, operation: Decision, now: string
): Items[number] {
  const guard = postGuard(table, report, post);
  if (operation === "resolve") return { ConditionCheck: guard };
  if (post?.status !== "READY") throw new Error("Post unavailable");
  if (operation === "remove-comment" && report.commentId) {
    return { Update: {
      ...guard,
      ConditionExpression: guard.ConditionExpression + " AND commentCount >= :one",
      UpdateExpression: "ADD commentCount :delta",
      ExpressionAttributeValues: { ...guard.ExpressionAttributeValues, ":one": 1, ":delta": -1 }
    } };
  }
  const hide = operation === "hide-post" && !report.commentId && report.target !== "preview";
  const clear = operation === "clear-preview" && report.target === "preview" && publicPreviewOf(post);
  if (!hide && !clear) throw new Error("Decision does not match the selected report");
  return { Update: {
    ...guard,
    UpdateExpression: "SET " + (hide ? "#status = :hidden, " : "") +
      "updatedAt = :now, #version = if_not_exists(#version, :zero) + :one REMOVE " +
      (hide ? "GSI1PK, GSI1SK, GSI2PK, GSI2SK" : "publicPreview"),
    ExpressionAttributeValues: {
      ...guard.ExpressionAttributeValues,
      ...(hide && { ":hidden": "HIDDEN" }), ":now": now, ":zero": 0, ":one": 1
    }
  } };
}

// Only close the exact open report and reviewed content. A second submission
// under the same key can have a different target, reason or creation time.
export function decisionItems(
  TableName: string, report: Report, { post, comment }: Reviewed,
  operation: Decision, archive: Record<string, unknown>, now: string,
  scope: "operator" | "web" = "operator"
): Items {
  reportRow.parse(report);
  const ambiguous = scope === "web" && !report.target && !report.commentId;
  if (ambiguous && operation !== "resolve") throw new Error("Ambiguous report target");
  if (archive.PK !== "MODERATION#CLOSED" || typeof archive.SK !== "string" || !archive.SK) {
    throw new Error("Invalid moderation archive");
  }
  return [
    { Delete: {
      TableName,
      Key: { PK: openReports, SK: report.SK },
      ConditionExpression:
        "postId = :post AND profileId = :profile AND reporterId = :reporter " +
        "AND createdAt = :created AND #reason = :reason AND " +
        (report.commentId ? "commentId = :comment" : "attribute_not_exists(commentId)") + " AND " +
        (report.target ? "#target = :target" : "attribute_not_exists(#target)"),
      ExpressionAttributeNames: { "#reason": "reason", "#target": "target" },
      ExpressionAttributeValues: {
        ":post": report.postId, ":profile": report.profileId, ":reporter": report.reporterId,
        ":created": report.createdAt, ":reason": report.reason,
        ...(report.commentId && { ":comment": report.commentId }),
        ...(report.target && { ":target": report.target })
      }
    } },
    { Put: { TableName, Item: archive, ConditionExpression: "attribute_not_exists(PK)" } },
    ambiguous ? { ConditionCheck: postGuard(TableName, webTarget(report), post) }
      : postAction(TableName, report, post, operation, now),
    ...commentActions(TableName, report, comment, operation === "remove-comment")
  ];
}
