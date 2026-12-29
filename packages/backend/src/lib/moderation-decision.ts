import { TransactWriteCommand, type TransactWriteCommandInput } from "@aws-sdk/lib-dynamodb";
import type { Decision } from "@digital-content/core/moderation";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import { documentClient } from "./dynamodb.js";
import { requireEnv } from "./env.js";
import { feedIndexKeys } from "./feed-index.js";
import { decisionItems, postGuard, type Post } from "./moderation.js";
import { noticeWrites } from "./moderation-notice.js";
import { action, conflictMarker, hideRecord, publicDecision, rationale, token } from "./moderation-queue.js";
import { loadReview, snapshot } from "./moderation-review.js";
import type { Moderator } from "./moderator.js";
import { activeProfileCondition } from "./profile-state.js";
import { caseKey, reportReason } from "./reports.js";
import { readReference, StaleReview } from "./review-reference.js";

type Writes = NonNullable<TransactWriteCommandInput["TransactItems"]>;
export const decisionRequest = z.strictObject({
  reviewToken: token, action, rationale, confirm: z.literal(true)
}).refine(input => {
  switch (input.action) {
    case "resolve": return ["no-violation", "duplicate", "unavailable"].includes(input.rationale);
    case "restore-post": return ["appeal", "mistake"].includes(input.rationale);
    default: return reportReason.safeParse(input.rationale).success;
  }
});

function restoreItems(
  table: string, post: Post, original: z.infer<typeof hideRecord>,
  archive: { caseId: string; decidedAt: string }
): Writes {
  // Reuse the original creation time and audience. A restoration must
  // never bump a post to the top or opt a legacy post into discovery.
  const feed = feedIndexKeys(post);
  const guard = postGuard(table, original, post);
  return [
    { Update: {
      ...guard,
      UpdateExpression: "SET #status = :ready, updatedAt = :now, #version = #version + :one, " +
        "GSI1PK = :profileKey, GSI1SK = :postKey" +
        (feed ? ", GSI2PK = :feedKey, GSI2SK = :feedPost" : " REMOVE GSI2PK, GSI2SK"),
      ExpressionAttributeValues: {
        ...guard.ExpressionAttributeValues,
        ":ready": "READY", ":now": archive.decidedAt, ":one": 1,
        ":profileKey": "PROFILE#" + post.profileId,
        ":postKey": "POST#" + post.createdAt + "#" + post.postId,
        ...(feed && { ":feedKey": feed.GSI2PK, ":feedPost": feed.GSI2SK })
      }
    } },
    { Update: {
      TableName: table, Key: caseKey(original.caseId),
      UpdateExpression: "SET restoredByCaseId = :newCase",
      ConditionExpression: "#action = :hide AND caseId = :original AND postId = :post AND profileId = :profile " +
        "AND hiddenVersion = :version AND postCreatedAt = :created AND attribute_not_exists(restoredByCaseId) " +
        "AND reportConflict = :conflict AND originalVisibility = :originalVisibility",
      ExpressionAttributeNames: { "#action": "action" },
      ExpressionAttributeValues: {
        ":newCase": archive.caseId, ":hide": "hide-post", ":original": original.caseId,
        ":post": post.postId, ":profile": post.profileId,
        ":version": post.version, ":created": post.createdAt,
        ":conflict": original.reportConflict, ":originalVisibility": original.originalVisibility
      }
    } },
    { Put: { TableName: table, Item: archive, ConditionExpression: "attribute_not_exists(PK)" } }
  ];
}

export async function decide(
  table: string, moderator: Moderator, input: z.infer<typeof decisionRequest>
): Promise<{ decision: Decision }> {
  const inspected = await readReference(moderator, "decision", input.reviewToken, snapshot);
  const current = await loadReview(table, moderator, inspected.source, inspected.withMedia);
  const { entry, actions, version, reviewed, details } = current;
  if (inspected.version !== version || !actions.includes(input.action)) throw new StaleReview();
  const { post } = reviewed;
  const caseId = uuidv7();
  const decidedAt = new Date().toISOString();
  const archive = {
    ...caseKey(caseId), caseId, ...details,
    reviewerId: moderator.user.userId, profileId: entry.row.profileId,
    reportConflict: entry.kind === "report"
      ? conflictMarker(caseId, entry.row.reporterId) : entry.row.reportConflict,
    ...(reviewed.comment && { commentConflict: conflictMarker(caseId, reviewed.comment.profileId) }),
    decidedAt, action: input.action, rationale: input.rationale,
    reviewedStatus: post?.status ?? "MISSING", reviewedVersion: post?.version,
    ...(entry.kind === "restore" && { sourceCaseId: entry.row.caseId }),
    ...(input.action === "hide-post" && {
      postCreatedAt: post?.createdAt, hiddenVersion: (post?.version ?? 0) + 1,
      originalVisibility: post?.visibility ?? null
    })
  };
  // Serialize the public subset before committing. Only the restricted
  // audit row stores the acting account ID. Never store reporter or text.
  const decision = publicDecision.parse(archive);
  let items: Writes;
  if (entry.kind === "restore" && input.action === "restore-post" && post) {
    items = restoreItems(table, post, entry.row, archive);
  } else if (entry.kind === "report" && input.action !== "restore-post") {
    items = decisionItems(table, entry.row, reviewed, input.action, archive, decidedAt);
  } else {
    throw new StaleReview();
  }
  // The creator and the commenter can be the same person. DynamoDB does
  // not allow two checks against the same item in one transaction.
  if (input.action !== "resolve") {
    const authors = new Set([entry.row.profileId]);
    if (reviewed.comment) authors.add(reviewed.comment.profileId);
    for (const profileId of authors) {
      items.push({ ConditionCheck: {
        TableName: requireEnv("PROFILES_TABLE_NAME"),
        Key: { PK: "PROFILE#" + profileId, SK: "METADATA" },
        ...activeProfileCondition(profileId)
      } });
    }
    const recipient = input.action === "remove-comment" ? reviewed.comment?.profileId : entry.row.profileId;
    if (!recipient) throw new StaleReview();
    items.push(...noticeWrites(table, recipient, decision));
  }
  await documentClient.send(new TransactWriteCommand({
    ClientRequestToken: caseId,
    TransactItems: [...moderator.checks, ...items]
  }));
  return { decision };
}
