import { randomUUID } from "node:crypto";
import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { z } from "zod";
import { authErrorResponse, requireOnboardedUser } from "../lib/auth.js";
import { batchRead } from "../lib/batch-read.js";
import { documentClient } from "../lib/dynamodb.js";
import { requireEnv } from "../lib/env.js";
import { json, parseJsonBody } from "../lib/http.js";
import { getMediaSigningConfig } from "../lib/media-config.js";
import { orbitInput, orbitKey, slot, storedOrbit } from "../lib/orbits.js";
import { toProfileResponse } from "../lib/profiles.js";

function realCreators(ids: string[]) {
  return ids.filter(id => !id.startsWith("orbit-"))
    .map(id => ({ PK: "PROFILE#" + id, SK: "METADATA" }));
}

async function listOrbits(userId: string) {
  const { Items = [] } = await documentClient.send(new QueryCommand({
    TableName: requireEnv("USERS_TABLE_NAME"),
    ConsistentRead: true,
    KeyConditionExpression: "PK = :viewer AND begins_with(SK, :orbit)",
    ExpressionAttributeValues: { ":viewer": "ORBITS#" + userId, ":orbit": "ORBIT#" },
    Limit: 8
  }));
  const orbits = Items.flatMap(item => storedOrbit(item) ?? []);
  const keys = realCreators(orbits.flatMap(orbit => orbit.profileIds));
  const records = await batchRead(requireEnv("PROFILES_TABLE_NAME"), keys);
  const profiles = await Promise.all(records.map(async row => {
    const { profileId, username, displayName, image } = await toProfileResponse(row, getMediaSigningConfig(), "small");
    return { profileId, username, displayName, image };
  }));
  return json(200, { orbits, profiles });
}

export async function handler(event: APIGatewayProxyEventV2) {
  try {
    const { userId } = requireOnboardedUser(event);
    const method = event.requestContext.http.method;
    if (method === "GET") return await listOrbits(userId);
    const { data: orbitId } = slot.safeParse(event.pathParameters?.orbitId);
    if (!orbitId) return json(400, { message: "Choose an available orbit." });
    const TableName = requireEnv("USERS_TABLE_NAME");
    const Key = orbitKey(userId, orbitId);
    if (method === "DELETE") {
      const revision = z.uuid().safeParse(event.queryStringParameters?.revision);
      if (!revision.success) return json(400, { message: "Missing orbit revision." });
      await documentClient.send(new DeleteCommand({
        TableName, Key,
        ConditionExpression: "revision = :revision",
        ExpressionAttributeValues: { ":revision": revision.data }
      }));
      return json(200, { orbitId });
    }
    if (method !== "PUT") return json(405, { message: "Unsupported action." });
    let body: unknown;
    try { body = parseJsonBody(event); }
    catch { return json(400, { message: "Invalid JSON." }); }
    const input = orbitInput.safeParse(body);
    if (!input.success) return json(400, { message: "Add a name and choose 1 to 8 different creators." });
    const { revision, ...fields } = input.data;
    const creators = realCreators(fields.profileIds);
    const profiles = await batchRead(requireEnv("PROFILES_TABLE_NAME"), creators);
    if (profiles.length !== creators.length) return json(400, { message: "A creator is no longer available." });
    const orbit = { ...fields, orbitId, revision: randomUUID(), updatedAt: new Date().toISOString() };
    await documentClient.send(new PutCommand({
      TableName, Item: { ...Key, ...orbit },
      ConditionExpression: revision ? "revision = :revision" : "attribute_not_exists(PK)",
      ExpressionAttributeValues: revision ? { ":revision": revision } : undefined
    }));
    return json(200, { orbit });
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) {
      return json(409, { message: "This orbit changed elsewhere. Reopen it to see the latest version." });
    }
    const denied = authErrorResponse(error);
    if (denied) return denied;
    throw error;
  }
}
