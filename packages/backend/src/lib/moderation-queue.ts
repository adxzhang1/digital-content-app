import { GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { batchRead } from "./batch-read.js";
import { documentClient } from "./dynamodb.js";
import { reportRow, type Report } from "./moderation.js";
import type { Moderator } from "./moderator.js";
import { openReports, reportReason } from "./reports.js";
import { readReference, reference, revision, StaleReview } from "./review-reference.js";

export const closedReports = "MODERATION#CLOSED";
export const token = z.string().min(1).max(4096);
const target = z.enum(["post", "comment", "preview"]);
const cursorData = z.object({ sk: z.string().min(1), filter: z.string() });
export const inboxQuery = z.strictObject({
  cursor: token.optional(), reason: reportReason.optional(), target: target.optional()
});
export const historyQuery = z.strictObject({ cursor: token.optional() });
export const selection = z.object({ sk: z.string().min(1), version: z.string() });
const pageSize = 20;

export const action = z.enum(["resolve", "hide-post", "remove-comment", "clear-preview", "restore-post"]);
export const rationale = z.union([reportReason, z.enum([
  "no-violation", "unavailable", "duplicate", "appeal", "mistake"
])]);

// Web decisions have time-ordered IDs. Legacy terminal decisions have a
// separate, operator-supplied case namespace and never enter this API.
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
export const publicDecision = z.object({
  caseId: z.uuidv7(),
  postId: id, commentId: id.optional(), target, legacy: z.literal(true).optional(),
  reportedAt: z.iso.datetime(), decidedAt: z.iso.datetime(), reason: reportReason,
  action, rationale, sourceCaseId: z.uuidv7().optional(), restoredByCaseId: z.uuidv7().optional()
});
// The audit table must support conflict checks without retaining raw
// reporter or commenter IDs. Derive a separate marker for each case.
export function conflictMarker(caseId: string, account: string) {
  return revision([caseId, account]);
}

const marker = z.string().regex(/^[0-9a-f]{64}$/);
const storedDecision = publicDecision.extend({
  profileId: id, reportConflict: marker, commentConflict: marker.optional()
});
export const hideRecord = storedDecision.extend({
  action: z.literal("hide-post"), target: z.literal("post"),
  hiddenVersion: z.number().int().positive(), postCreatedAt: z.iso.datetime(),
  originalVisibility: z.string().nullable()
});

export function subject(report: Report) {
  return {
    target: report.target ?? (report.commentId ? "comment" : "post"),
    ...(!report.target && !report.commentId && { legacy: true as const }),
    postId: report.postId, ...(report.commentId && { commentId: report.commentId }),
    reason: report.reason, reportedAt: report.createdAt
  };
}

function reportVersion(row: Report) {
  return revision([row.SK, row.profileId, row.target, row.createdAt, row.reason]);
}

function independentReviewer(row: Report, mod: Moderator) {
  return row.reporterId !== mod.user.userId && row.profileId !== mod.user.profileId;
}

export async function listReports(table: string, mod: Moderator, query: z.infer<typeof inboxQuery>) {
  const filter = [query.target, query.reason].join("/");
  const cursor = query.cursor && await readReference(mod, "inbox", query.cursor, cursorData);
  if (cursor && cursor.filter !== filter) throw new StaleReview();
  const page = await documentClient.send(new QueryCommand({
    TableName: table, ConsistentRead: true, Limit: pageSize,
    KeyConditionExpression: "PK = :open",
    ExpressionAttributeValues: { ":open": openReports },
    ExclusiveStartKey: cursor ? { PK: openReports, SK: cursor.sk } : undefined
  }));
  // One bounded query per page, even for sparse filters. A page with no
  // matches can still lead to more reports.
  const candidates = reportRow.array().parse(page.Items ?? []).filter(row =>
    independentReviewer(row, mod) && (!query.target || subject(row).target === query.target) &&
    (!query.reason || query.reason === row.reason));
  // Reports identify the post owner. Check reply authors separately before
  // disclosing a reason or token to the reviewer.
  const commentKeys = candidates.flatMap(row => row.commentId
    ? [{ PK: "POST#" + row.postId, SK: "COMMENT#" + row.commentId }] : []);
  const comments = await batchRead(table, commentKeys, ["commentId", "profileId"]);
  const byKey = new Map(comments.map(item => [item.PK + "#" + item.SK, item]));
  const rows = candidates.filter(row => {
    if (!row.commentId) return true;
    const comment = byKey.get("POST#" + row.postId + "#COMMENT#" + row.commentId);
    // Missing replies remain eligible for dismissal as unavailable.
    return !comment || (comment.commentId === row.commentId && typeof comment.profileId === "string" &&
      comment.profileId !== mod.user.profileId);
  });
  const reports = await Promise.all(rows.map(async row => ({
    ...subject(row),
    reportToken: await reference(mod, "report", { sk: row.SK, version: reportVersion(row) })
  })));
  const nextCursor = page.LastEvaluatedKey
    ? await reference(mod, "inbox", { sk: page.LastEvaluatedKey.SK, filter }) : undefined;
  return { reports, nextCursor };
}

export async function currentReport(table: string, mod: Moderator, source: z.infer<typeof selection>) {
  const { Item } = await documentClient.send(new GetCommand({
    TableName: table, Key: { PK: openReports, SK: source.sk }, ConsistentRead: true
  }));
  const report = reportRow.safeParse(Item).data;
  if (!report || report.SK !== source.sk || reportVersion(report) !== source.version ||
      !independentReviewer(report, mod)) throw new StaleReview();
  return report;
}

export const caseKey = (caseId: string) => ({ PK: closedReports, SK: "REVIEW#" + caseId });

function independentDecision(row: z.infer<typeof storedDecision>, mod: Moderator) {
  const source = row.action === "restore-post" ? row.sourceCaseId : row.caseId;
  return source && row.profileId !== mod.user.profileId &&
    row.reportConflict !== conflictMarker(source, mod.user.userId) &&
    row.commentConflict !== conflictMarker(row.caseId, mod.user.profileId);
}

export async function listDecisions(table: string, mod: Moderator, query: z.infer<typeof historyQuery>) {
  const cursor = query.cursor && await readReference(mod, "history", query.cursor, cursorData);
  const page = await documentClient.send(new QueryCommand({
    TableName: table, ConsistentRead: true, Limit: pageSize, ScanIndexForward: false,
    KeyConditionExpression: "PK = :closed AND begins_with(SK, :prefix)",
    ExpressionAttributeValues: { ":closed": closedReports, ":prefix": "REVIEW#" },
    ExclusiveStartKey: cursor ? { PK: closedReports, SK: cursor.sk } : undefined
  }));
  const decisions = await eligibleDecisions(table, mod, page.Items ?? []);
  const nextCursor = page.LastEvaluatedKey
    ? await reference(mod, "history", { sk: page.LastEvaluatedKey.SK, filter: "" }) : undefined;
  return { decisions, nextCursor };
}

// Use the same conflict checks and strict public projection for a history
// page or a single case. Never copy arbitrary audit fields into a response.
export async function eligibleDecisions(table: string, mod: Moderator, items: readonly Record<string, unknown>[]) {
  const rows = items.flatMap(item => {
    const row = storedDecision.safeParse(item).data;
    if (!row || !independentDecision(row, mod)) return [];
    const pending = row.action === "hide-post" && !row.restoredByCaseId;
    const hidden = pending && !row.legacy ? hideRecord.safeParse(item).data : undefined;
    return [{ decision: publicDecision.parse(row), pending, hidden }];
  });
  // Only pending hides need a live match. This is a UI hint. Review and
  // restoration still verify the complete current state independently.
  const keys = rows.flatMap(({ hidden }) => hidden ? [{ PK: "POST#" + hidden.postId, SK: "METADATA" }] : []);
  const posts = await batchRead(table, keys, ["status", "version", "postId", "createdAt", "profileId", "visibility"]);
  const byKey = new Map(posts.filter(item => item.SK === "METADATA").map(item => [item.PK, item]));
  return rows.map(({ decision, pending, hidden }) => {
    const post = hidden && byKey.get("POST#" + hidden.postId);
    const matches = hidden && post?.status === "HIDDEN" && post.postId === hidden.postId &&
      post.profileId === hidden.profileId && post.version === hidden.hiddenVersion &&
      post.createdAt === hidden.postCreatedAt && (post.visibility ?? null) === hidden.originalVisibility;
    return { ...decision, ...(pending && !matches && { unavailable: true as const }) };
  });
}

export async function hiddenCase(table: string, mod: Moderator, caseId: string) {
  const { Item } = await documentClient.send(new GetCommand({
    TableName: table, Key: caseKey(caseId), ConsistentRead: true
  }));
  const hidden = hideRecord.safeParse(Item).data;
  if (!hidden || hidden.caseId !== caseId || !independentDecision(hidden, mod) ||
      hidden.restoredByCaseId || hidden.legacy) throw new StaleReview();
  return hidden;
}
