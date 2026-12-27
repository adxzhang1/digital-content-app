import { randomUUID } from "node:crypto";
import { GetCommand, PutCommand, type DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";

export const category = z.enum(["ACCOUNT", "BILLING", "SAFETY", "APPEAL", "CLOSURE"]);
export type Category = z.infer<typeof category>;
const lifetimeSeconds = 90 * 24 * 60 * 60;
const cooldownSeconds = 60;
const maxMessages = 12;

const allowsUpdates = (topic: Category) => topic === "APPEAL" || topic === "SAFETY";

export const messageBody = z.string().trim().min(1).max(1200)
  .transform(body => body.replace(/\r\n?/g, "\n"))
  .refine(body => !/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(body));
export const submission = z.strictObject({
  category,
  requestId: z.uuidv4(),
  message: messageBody,
  revision: z.uuid().optional()
});

const userMessage = z.object({
  author: z.literal("YOU"), body: messageBody, createdAt: z.iso.datetime(), requestId: z.uuidv4()
});
const reply = z.object({
  author: z.literal("SUPPORT"), body: messageBody, createdAt: z.iso.datetime()
});
const stored = z.object({
  id: z.uuid(),
  category,
  status: z.enum(["OPEN", "REPLIED", "CLOSED", "WITHDRAWN"]),
  revision: z.uuid(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  expiresAt: z.number().int().positive(),
  nextMessageAt: z.number().int().positive(),
  withdrawnFrom: z.uuid().optional(),
  messages: z.array(z.discriminatedUnion("author", [userMessage, reply])).max(maxMessages)
}).refine(value => {
  if (value.status === "WITHDRAWN") return !value.messages.length && !!value.withdrawnFrom;
  if (!value.messages.length || value.withdrawnFrom) return false;
  if (value.status === "OPEN" && value.messages.length >= maxMessages) return false;
  if (value.status === "REPLIED" && value.messages.length + 2 > maxMessages) return false;
  if (value.messages[0].author !== "YOU") return false;
  return value.messages.every((m, i) => i === 0 || value.messages[i - 1].author !== m.author ||
    (m.author === "YOU" && allowsUpdates(value.category))) &&
    (value.messages.at(-1)?.author === "YOU") === (value.status === "OPEN");
});

export type SupportCase = z.infer<typeof stored>;
type Key = { PK: string; SK: string };

export function supportKey(userId: string, topic: Category): Key {
  return { PK: "USER#" + userId, SK: "CASE#" + topic };
}

// The queue is a sparse KEYS_ONLY index. Only operators can read it. Neither
// the index nor the public response contains an email or a request token.
export function queueKey(value: SupportCase) {
  if (value.status !== "OPEN") return {};
  // Adding another incident must not send the first unanswered one
  // to the back of the operator queue.
  const firstUnanswered = value.messages.findLastIndex(m => m.author === "SUPPORT") + 1;
  return { queue: "OPEN", position: value.messages[firstUnanswered].createdAt + "#" + value.id };
}

function canAddDetails(item: SupportCase) {
  return item.status === "OPEN" && allowsUpdates(item.category) && item.messages.length + 2 <= maxMessages;
}

export function mustCloseOnReply(item: SupportCase) {
  // Leave room for one more exchange if the operator invites a follow-up.
  return item.messages.length + 3 > maxMessages;
}

export function currentCase(item: Record<string, unknown> | undefined, key: Key, now: number) {
  if (!item || (typeof item.expiresAt === "number" && item.expiresAt <= now)) return;
  const value = stored.parse(item);
  if (item.PK !== key.PK || item.SK !== key.SK || key.SK !== "CASE#" + value.category) {
    throw new Error("Unexpected support record.");
  }
  return value;
}

export function visibleCase(value: SupportCase) {
  const { id, category, status, revision, createdAt, updatedAt, expiresAt, messages } = value;
  return {
    id, category, status, revision, createdAt, updatedAt, expiresAt,
    ...(canAddDetails(value) && { canAddDetails: true }),
    messages: messages.map(({ author, body, createdAt }) => ({ author, body, createdAt }))
  };
}

export async function readCase(db: DynamoDBDocumentClient, table: string, key: Key, now: number) {
  const { Item } = await db.send(new GetCommand({ TableName: table, Key: key, ConsistentRead: true }));
  return currentCase(Item, key, now);
}

export async function writeCase(
  db: DynamoDBDocumentClient, table: string, key: Key, before: SupportCase | undefined,
  after: SupportCase, now: number
) {
  // Replacing the whole record also removes the queue fields on a response
  // and clears every message and request ID on withdrawal.
  await db.send(new PutCommand({
    TableName: table,
    Item: { ...key, ...stored.parse(after), ...queueKey(after) },
    ConditionExpression: before
      ? "revision = :old AND expiresAt > :now"
      : "attribute_not_exists(PK) OR expiresAt <= :now",
    ExpressionAttributeValues: before ? { ":old": before.revision, ":now": now } : { ":now": now }
  }));
}

export type Timestamp = { iso: string; seconds: number };
export function timestamp(time = Date.now()): Timestamp {
  return { iso: new Date(time).toISOString(), seconds: Math.floor(time / 1000) };
}

function revision(time: Timestamp) {
  return { updatedAt: time.iso, revision: randomUUID(), expiresAt: time.seconds + lifetimeSeconds };
}

export function submitCase(
  before: SupportCase | undefined, input: z.infer<typeof submission>, time: Timestamp
): SupportCase | "conflict" | "limited" {
  const duplicate = before?.messages.find(m => m.author === "YOU" && m.requestId === input.requestId);
  if (before && duplicate) return duplicate.body === input.message ? before : "conflict";
  if (before?.revision !== input.revision || (before && before.category !== input.category) ||
      (before?.status === "OPEN" && !canAddDetails(before))) return "conflict";
  if (before && before.nextMessageAt > time.seconds) return "limited";
  const ongoing = before?.status === "REPLIED" || before?.status === "OPEN" ? before : undefined;
  return {
    id: ongoing?.id ?? randomUUID(), category: input.category, createdAt: ongoing?.createdAt ?? time.iso,
    ...revision(time), nextMessageAt: time.seconds + cooldownSeconds, status: "OPEN",
    messages: [...(ongoing?.messages ?? []), {
      author: "YOU", body: input.message, requestId: input.requestId, createdAt: time.iso
    }]
  };
}

export function withdrawCase(before: SupportCase | undefined, expected: string, time: Timestamp) {
  if (!before) return;
  if (before.status === "WITHDRAWN" && before.withdrawnFrom === expected) return before;
  if (before.revision !== expected || !["OPEN", "REPLIED"].includes(before.status)) return;
  return {
    ...before, ...revision(time), status: "WITHDRAWN" as const, withdrawnFrom: expected, messages: []
  };
}

export function replyToCase(before: SupportCase, body: string, close: boolean, time: Timestamp): SupportCase {
  if (before.status !== "OPEN" || before.expiresAt <= time.seconds) throw new Error("Inactive request.");
  if (!close && mustCloseOnReply(before)) throw new Error("Final reply must close the request.");
  return {
    ...before, ...revision(time), status: close ? "CLOSED" : "REPLIED",
    messages: [...before.messages, { author: "SUPPORT", body: messageBody.parse(body), createdAt: time.iso }]
  };
}
