import { QueryCommand, type DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import {
  category, messageBody, mustCloseOnReply, queueKey, readCase, replyToCase, timestamp, writeCase
} from "../lib/support.js";

const operation = z.enum(["list", "view", "reply", "close"]);
const pointer = z.object({
  PK: z.string().regex(/^USER#u_[A-Za-z0-9_-]{1,96}$/),
  SK: z.string().startsWith("CASE#"),
  position: z.string(),
  queue: z.literal("OPEN")
}).refine(key => category.safeParse(key.SK.slice(5)).success &&
  z.iso.datetime().safeParse(key.position.split("#")[0]).success &&
  z.uuid().safeParse(key.position.split("#")[1]).success &&
  key.position.split("#").length === 2);

export function options(args: string[], env: NodeJS.ProcessEnv, privateTerminal: boolean) {
  if (!privateTerminal || args.length > 1) throw new Error("Use an interactive private terminal.");
  const table = z.string().regex(/^DigitalContentApp-(dev|prod)-SupportTable[A-Za-z0-9-]+$/)
    .parse(env.SUPPORT_TABLE_NAME);
  const region = z.string().regex(/^[a-z]{2}(?:-[a-z]+)+-[0-9]+$/).parse(env.AWS_REGION);
  return { operation: operation.parse(args[0] ?? "list"), table, region };
}

type Terminal = { print(line: string): void; ask(prompt: string): Promise<string> };

function quoted(text: string) {
  return JSON.stringify(text).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
}

async function select(
  db: DynamoDBDocumentClient, table: string, interactive: boolean, terminal: Terminal
) {
  let cursor: Record<string, unknown> | undefined;
  do {
    const result = await db.send(new QueryCommand({
      TableName: table, IndexName: "OpenRequests", Limit: 20,
      KeyConditionExpression: "#queue = :open",
      ExpressionAttributeNames: { "#queue": "queue" },
      ExpressionAttributeValues: { ":open": "OPEN" },
      ExclusiveStartKey: cursor
    }));
    const items = (result.Items ?? []).map(item => pointer.parse(item));
    cursor = result.LastEvaluatedKey;
    items.forEach((item, i) => terminal.print(
      `${i + 1}. ${item.position.split("#")[0]}   ${item.SK.slice(5)}`
    ));
    if (!items.length && !cursor) terminal.print("No open requests.");
    if (!interactive && !cursor) return;
    const more = cursor ? "n for the next page, " : "";
    const input = await terminal.ask((interactive ? "Select a number, " : "") + more + "Enter to stop. ");
    if (cursor && input === "n") continue;
    if (!input || !interactive || !/^[1-9][0-9]?$/.test(input)) return;
    return items[Number(input) - 1];
  } while (cursor);
}

// Never include messages in list output or accept them on the command line.
// The operator reviews one validated record in a private session. JSON quotes
// keep each line of user-provided text visibly separate from terminal prompts.
export async function reviewSupport(
  db: DynamoDBDocumentClient, config: ReturnType<typeof options>, terminal: Terminal
) {
  const { operation, table, region } = config;
  terminal.print(`Support · ${table} · ${region}`);
  const selected = await select(db, table, operation !== "list", terminal);
  if (!selected) return;
  const key = { PK: selected.PK, SK: selected.SK };
  const current = await readCase(db, table, key, timestamp().seconds);
  if (!current || queueKey(current).position !== selected.position) {
    terminal.print("This request expired or changed. Refresh the inbox.");
    return;
  }
  terminal.print(`${current.category} · ${current.id} · Account ${selected.PK.slice(5)}`);
  for (const message of current.messages) {
    const label = message.author === "YOU" ? "Customer" : "Support";
    terminal.print(`${message.createdAt} ${label}   ${quoted(message.body)}`);
  }
  if (operation === "view") return;
  if (current.category === "CLOSURE") {
    terminal.print("Closing this conversation never deletes an account, cancels a renewal or removes data.");
  }
  if (operation === "reply" && mustCloseOnReply(current)) {
    terminal.print("The next reply must end this conversation. Use close after review.");
    return;
  }
  const response = await terminal.ask("Private reply for the customer (one line, Enter to cancel) ");
  if (!response.trim()) return;
  const body = messageBody.parse(response);
  const close = operation === "close";
  terminal.print((close ? "Send and close" : "Send and allow a reply") + " · " + quoted(body));
  const confirmation = operation.toUpperCase() + " " + current.id;
  if (await terminal.ask("Type " + confirmation + " to confirm. ") !== confirmation) {
    terminal.print("Cancelled.");
    return;
  }
  const time = timestamp();
  const next = replyToCase(current, body, close, time);
  await writeCase(db, table, key, current, next, time.seconds);
  terminal.print("Response saved in the customer's private inbox.");
}
