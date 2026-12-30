import { recordIdPattern } from "@digital-content/core/ids";
import { usernamePattern, usernamePrefixPattern } from "@digital-content/core/profiles";
import { GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { batchRead } from "../lib/batch-read.js";
import {
  creatorKey, creatorSearchKey, matchesCreator, usernameKey
} from "../lib/creator-search.js";
import { documentClient } from "../lib/dynamodb.js";
import { requireEnv } from "../lib/env.js";
import { json } from "../lib/http.js";
import { getMediaSigningConfig } from "../lib/media-config.js";
import { toProfileResponse } from "../lib/profiles.js";
import { isActiveProfile } from "../lib/profile-state.js";

type Candidate = { username: string; profileId: string };

async function loadCandidates(table: string, q: string, limit: number, cursor?: string) {
  const prefix = creatorSearchKey(q);
  const [result, legacy] = await Promise.all([
    documentClient.send(new QueryCommand({
      TableName: table,
      ConsistentRead: true,
      KeyConditionExpression: "PK = :partition AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: { ":partition": prefix.PK, ":prefix": prefix.SK },
      ProjectionExpression: "SK, profileId",
      ExclusiveStartKey: cursor ? creatorSearchKey(cursor) : undefined,
      Limit: limit + 1
    })),
    // Profiles created before the directory launch have a canonical alias
    // but may have no search pointer. The exact hit always sorts first.
    !cursor && usernamePattern.test(q) ? documentClient.send(new GetCommand({
      TableName: table, Key: usernameKey(q), ConsistentRead: true, ProjectionExpression: "profileId"
    })) : undefined
  ]);
  const items: Candidate[] = [];
  if (legacy?.Item) items.push({ username: q, profileId: legacy.Item.profileId });
  for (const record of result.Items ?? []) {
    if (typeof record.SK !== "string" || !record.SK.startsWith(prefix.SK)) continue;
    const username = record.SK.slice("USERNAME#".length);
    if (username === q || !usernamePattern.test(username)) continue;
    items.push({ username, profileId: record.profileId });
  }

  // Advance by examined names, even if some no longer have a valid owner.
  const page = items.slice(0, limit);
  const more = items.length > limit || Boolean(result.LastEvaluatedKey);
  return {
    candidates: page.filter(item =>
      typeof item.profileId === "string" && recordIdPattern.test(item.profileId)),
    nextCursor: more ? page.at(-1)?.username : undefined
  };
}

async function publicCreator(profile: Record<string, unknown>) {
  const { profileId, username, displayName, bio, image } =
    await toProfileResponse(profile, getMediaSigningConfig(), "small");
  return { profileId, username, displayName, bio, image };
}

export async function handler(event: APIGatewayProxyEventV2) {
  const { q = "", cursor, limit = "12" } = event.queryStringParameters ?? {};
  if (!usernamePrefixPattern.test(q) || !/^([1-9]|1[0-2])$/.test(limit) ||
      (cursor !== undefined && (!usernamePattern.test(cursor) || !cursor.startsWith(q)))) {
    return json(400, {
      code: "INVALID_SEARCH",
      message: "Use 2–32 lowercase letters, numbers or hyphens, starting with a letter or number."
    });
  }

  const table = requireEnv("PROFILES_TABLE_NAME");
  const { candidates, nextCursor } = await loadCandidates(table, q, Number(limit), cursor);
  // Search pointers are routing hints only. Recheck both ends of each
  // username mapping before returning names or signing current avatars.
  const rows = await batchRead(table, candidates.flatMap(({ username, profileId }) => [
    usernameKey(username), creatorKey(profileId)
  ]));
  const byKey = new Map(rows.map(row => [row.PK, row]));
  const profiles = await Promise.all(candidates.flatMap(({ username, profileId }) => {
    const alias = byKey.get(usernameKey(username).PK);
    const profile = byKey.get(creatorKey(profileId).PK);
    if (!isActiveProfile(alias, profileId) || !profile || !matchesCreator(profile, username, profileId)) return [];
    return [publicCreator(profile)];
  }));
  return json(200, { profiles, nextCursor });
}
