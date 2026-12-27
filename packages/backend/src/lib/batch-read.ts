import { BatchGetCommand } from "@aws-sdk/lib-dynamodb";
import { setTimeout as sleep } from "node:timers/promises";
import { documentClient } from "./dynamodb.js";

type Key = { PK: string; SK: string };
type Item = Record<string, unknown>;

// Strongly consistent base-table reads for access decisions. DynamoDB omits
// missing records, does not preserve order and rejects duplicate keys.
export async function batchRead(table: string, keys: Key[], fields?: string[]): Promise<Item[]> {
  const columns = fields && [...new Set(["PK", "SK", ...fields])];
  const projection = columns ? {
    ProjectionExpression: columns.map((_, index) => "#f" + index).join(", "),
    ExpressionAttributeNames: Object.fromEntries(columns.map((name, index) => ["#f" + index, name]))
  } : {};
  const unique = [...new Map(keys.map(key => [JSON.stringify([key.PK, key.SK]), key])).values()];
  const items: Item[] = [];
  for (let offset = 0; offset < unique.length; offset += 100) {
    let remaining: Item[] = unique.slice(offset, offset + 100);
    for (let attempt = 0; remaining.length && attempt < 4; attempt++) {
      if (attempt) await sleep((10 + Math.random() * 10) * 2 ** attempt);
      const result = await documentClient.send(new BatchGetCommand({
        RequestItems: { [table]: { Keys: remaining, ConsistentRead: true, ...projection } }
      }));
      items.push(...(result.Responses?.[table] ?? []));
      remaining = result.UnprocessedKeys?.[table]?.Keys ?? [];
    }
    if (remaining.length) throw new Error("Incomplete DynamoDB batch read.");
  }
  return items;
}
