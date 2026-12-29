import { recordIdPattern } from "@digital-content/core/ids";
import { usernamePattern } from "@digital-content/core/profiles";
import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { batchRead } from "../lib/batch-read.js";
import {
  creatorKey, creatorSearchKey, matchesCreator, usernameKey
} from "../lib/creator-search.js";
import { documentClient } from "../lib/dynamodb.js";

// Optional operator command for explicit legacy handles only. Rerunning a
// partially completed batch is safe. Existing pointers are never overwritten.
export async function indexCreators(table: string, args: string[]) {
  const apply = args[0] === "--apply";
  const names = [...new Set(apply ? args.slice(1) : args)];
  if (!/^[a-zA-Z0-9._-]{3,255}$/.test(table) || names.length < 1 || names.length > 50 ||
      names.some(name => !usernamePattern.test(name))) {
    throw new Error("Supply PROFILES_TABLE_NAME and 1–50 exact lowercase usernames after optional --apply.");
  }

  const directory = await batchRead(table, names.flatMap(name => [usernameKey(name), creatorSearchKey(name)]));
  const owners = new Map<string, string>();
  const pointers = new Map<string, unknown>();
  for (const { PK, SK, profileId } of directory) {
    if (typeof PK !== "string" || typeof SK !== "string") continue;
    if (SK === "METADATA" && typeof profileId === "string" && recordIdPattern.test(profileId)) {
      owners.set(PK, profileId);
    } else {
      pointers.set(SK, profileId);
    }
  }
  const profiles = await batchRead(table, Array.from(owners.values(), creatorKey));
  const byKey = new Map(profiles.map(profile => [profile.PK, profile]));
  const results = [];
  for (const username of names) {
    const profileId = owners.get(usernameKey(username).PK);
    const key = creatorSearchKey(username);
    if (!profileId || !matchesCreator(byKey.get(creatorKey(profileId).PK), username, profileId)) {
      results.push({ username, status: "missing or stale" });
    } else if (pointers.has(key.SK)) {
      const status = pointers.get(key.SK) === profileId ? "already indexed" : "conflict";
      results.push({ username, status });
    } else if (apply) {
      await addPointer(table, username, profileId);
      results.push({ username, status: "indexed" });
    } else {
      results.push({ username, status: "would index" });
    }
  }
  return results;
}

async function addPointer(TableName: string, username: string, profileId: string) {
  // Abort if either side changed since the reads, including a concurrent
  // deletion, rename or registration of the same handle.
  await documentClient.send(new TransactWriteCommand({
    TransactItems: [
      { ConditionCheck: {
        TableName, Key: usernameKey(username), ConditionExpression: "profileId = :owner",
        ExpressionAttributeValues: { ":owner": profileId }
      } },
      { ConditionCheck: {
        TableName, Key: creatorKey(profileId),
        ConditionExpression: "profileId = :owner AND #handle = :name AND attribute_not_exists(deletedAt) " +
          "AND (attribute_not_exists(#status) OR #status = :active)",
        ExpressionAttributeNames: { "#handle": "username", "#status": "status" },
        ExpressionAttributeValues: { ":owner": profileId, ":name": username, ":active": "ACTIVE" }
      } },
      { Put: {
        TableName, Item: { ...creatorSearchKey(username), profileId },
        ConditionExpression: "attribute_not_exists(PK)"
      } }
    ]
  }));
}
