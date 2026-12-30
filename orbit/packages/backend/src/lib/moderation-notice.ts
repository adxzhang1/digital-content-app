import { recordIdPattern } from "@digital-content/core/ids";
import { v7 as uuidv7 } from "uuid";
import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { activityExpiry, activityIdPattern, inboxKey, readKey } from "./activity.js";
import { batchRead } from "./batch-read.js";
import { documentClient } from "./dynamodb.js";
import type { publicDecision } from "./moderation-queue.js";
import { reportReason } from "./reports.js";

const recordId = z.string().regex(recordIdPattern);
const uuid = z.string().regex(activityIdPattern);
const common = {
  id: uuid, caseId: uuid, kind: z.literal("MODERATION"), createdAt: z.iso.datetime(), postId: recordId
};
const notice = z.discriminatedUnion("action", [
  z.strictObject({ ...common, action: z.enum(["hide-post", "clear-preview"]), rationale: reportReason }),
  z.strictObject({ ...common, action: z.literal("remove-comment"), rationale: reportReason, commentId: recordId }),
  z.strictObject({
    ...common, action: z.literal("restore-post"), rationale: z.enum(["appeal", "mistake"]), sourceCaseId: uuid
  })
]);
export type ModerationNotice = z.infer<typeof notice>;

// The recipient needs the case and reason for an appeal. Never copy the
// report or decision record, including its author, reviewer or conflict data.
export function noticeWrites(table: string, recipientProfileId: string, decision: z.infer<typeof publicDecision>) {
  const { caseId, decidedAt, action, rationale, postId, commentId, sourceCaseId } = decision;
  // Activity cursors can appear in URLs. Keep case references out of them.
  const event = notice.parse({
    id: uuidv7(), caseId, kind: "MODERATION", createdAt: decidedAt, action, rationale, postId,
    ...(commentId && { commentId }), ...(sourceCaseId && { sourceCaseId })
  });
  const expiresAt = activityExpiry(Date.parse(decidedAt));
  return [{ Put: {
    TableName: table,
    Item: {
      ...inboxKey(recipientProfileId, event.id), recipientProfileId,
      ...event, expiresAt
    },
    ConditionExpression: "attribute_not_exists(PK)"
  } }, { Put: {
    TableName: table,
    // A sparse lookup for the recipient, with no case or content copied.
    Item: { ...noticeKey(recipientProfileId, event.id), expiresAt },
    ConditionExpression: "attribute_not_exists(PK)"
  } }] as const;
}

// Moderation can remove the underlying post or comment. Read the notice
// itself without hydrating any actor, content or private audit record.
export function readNotice(item: Record<string, unknown>, recipientId: string, now: number) {
  const { PK, SK, recipientProfileId, expiresAt, ...fields } = item;
  if (recipientProfileId !== recipientId || typeof expiresAt !== "number" || expiresAt <= now) return;
  const event = notice.safeParse(fields).data;
  if (!event || event.id === event.caseId || expiresAt !== activityExpiry(Date.parse(event.createdAt))) return;
  const expected = inboxKey(recipientId, event.id);
  if (PK === expected.PK && SK === expected.SK) return event;
}

const prefix = "NOTICE#";
function noticeKey(recipientId: string, id: string) {
  return { PK: "PROFILE#" + recipientId, SK: prefix + id };
}

// A creator can have many pages of likes between decisions. Read one
// bounded, strongly consistent page without walking the social inbox.
export async function noticePage(table: string, recipientId: string, cursor?: string) {
  const PK = "PROFILE#" + recipientId;
  const page = await documentClient.send(new QueryCommand({
    TableName: table, ConsistentRead: true, Limit: 24, ScanIndexForward: false,
    KeyConditionExpression: "PK = :owner AND begins_with(SK, :prefix)",
    ExpressionAttributeValues: { ":owner": PK, ":prefix": prefix },
    ExclusiveStartKey: cursor ? noticeKey(recipientId, cursor) : undefined
  }));
  const idOf = (key: Record<string, unknown> | undefined) => {
    if (key?.PK !== PK || typeof key.SK !== "string" || !key.SK.startsWith(prefix)) return;
    const id = key.SK.slice(prefix.length);
    return activityIdPattern.test(id) ? id : undefined;
  };
  const now = Math.floor(Date.now() / 1000);
  const ids = new Set((page.Items ?? []).flatMap(row => {
    const id = idOf(row);
    return id && typeof row.expiresAt === "number" && row.expiresAt > now ? [id] : [];
  }));
  const nextCursor = idOf(page.LastEvaluatedKey);
  if (!ids.size) return { events: [], nextCursor };
  const watermark = readKey(recipientId);
  const rows = await batchRead(table, [watermark, ...Array.from(ids, id => inboxKey(recipientId, id))]);
  const through = rows.find(row => row.PK === PK && row.SK === watermark.SK)?.throughId;
  const events = rows.flatMap(row => {
    const event = readNotice(row, recipientId, now);
    if (!event || !ids.has(event.id)) return [];
    return [{ ...event, read: typeof through === "string" && event.id <= through }];
  });
  return { events: events.sort((a, b) => a.id > b.id ? -1 : a.id < b.id ? 1 : 0), nextCursor };
}
