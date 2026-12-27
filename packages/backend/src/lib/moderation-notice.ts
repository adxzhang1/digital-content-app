import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import { activityExpiry, activityIdPattern, inboxKey } from "./activity.js";
import type { publicDecision } from "./moderation-queue.js";
import { reportReason } from "./reports.js";

const recordId = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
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
export function noticePut(table: string, recipientProfileId: string, decision: z.infer<typeof publicDecision>) {
  const { caseId, decidedAt, action, rationale, postId, commentId, sourceCaseId } = decision;
  // Activity cursors can appear in URLs. Keep case references out of them.
  const event = notice.parse({
    id: uuidv7(), caseId, kind: "MODERATION", createdAt: decidedAt, action, rationale, postId,
    ...(commentId && { commentId }), ...(sourceCaseId && { sourceCaseId })
  });
  return { Put: {
    TableName: table,
    Item: {
      ...inboxKey(recipientProfileId, event.id), recipientProfileId,
      ...event, expiresAt: activityExpiry(Date.parse(decidedAt))
    },
    ConditionExpression: "attribute_not_exists(PK)"
  } };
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
