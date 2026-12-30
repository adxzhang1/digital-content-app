import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { z } from "zod";
import { authErrorResponse, requireOnboardedUser } from "../lib/auth.js";
import { documentClient } from "../lib/dynamodb.js";
import { requireEnv } from "../lib/env.js";
import { json, parseJsonBody } from "../lib/http.js";
import {
  category, currentCase, readCase, submission, submitCase, supportKey, timestamp,
  visibleCase, withdrawCase, writeCase
} from "../lib/support.js";

const conflict = () => json(409, { message: "This request has changed. Refresh to see the latest response." });

async function list(table: string, userId: string, now: number) {
  const PK = "USER#" + userId;
  const { Items = [] } = await documentClient.send(new QueryCommand({
    TableName: table, ConsistentRead: true, Limit: category.options.length,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
    ExpressionAttributeValues: { ":pk": PK, ":prefix": "CASE#" }
  }));
  const cases = Items.flatMap(item => {
    const current = currentCase(item, { PK, SK: item.SK }, now);
    return current ? [visibleCase(current)] : [];
  });
  return json(200, { cases: cases.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) });
}

export async function handler(event: APIGatewayProxyEventV2) {
  try {
    const { userId } = requireOnboardedUser(event);
    const table = requireEnv("SUPPORT_TABLE_NAME");
    const time = timestamp();
    const method = event.requestContext.http.method;
    if (method === "GET") return await list(table, userId, time.seconds);
    if (method === "DELETE") {
      const topic = category.safeParse(event.pathParameters?.category);
      const revision = z.uuid().safeParse(event.queryStringParameters?.revision);
      if (!topic.success || !revision.success) return json(400, { message: "Choose a current request." });
      const key = supportKey(userId, topic.data);
      const before = await readCase(documentClient, table, key, time.seconds);
      const after = withdrawCase(before, revision.data, time);
      if (!after) return conflict();
      if (after !== before) await writeCase(documentClient, table, key, before, after, time.seconds);
      return json(200, { case: visibleCase(after) });
    }
    if (method !== "POST") return json(405, { message: "Unsupported action." });
    let body: unknown;
    try { body = parseJsonBody(event); }
    catch { return json(400, { message: "Invalid JSON." }); }
    const parsed = submission.safeParse(body);
    if (!parsed.success) return json(400, { message: "Choose a topic and enter a message of 1 to 1,200 characters." });
    const key = supportKey(userId, parsed.data.category);
    const before = await readCase(documentClient, table, key, time.seconds);
    const after = submitCase(before, parsed.data, time);
    if (after === "limited") return json(429, { message: "Wait a minute before sending another message on this topic." });
    if (after === "conflict") return conflict();
    if (after !== before) await writeCase(documentClient, table, key, before, after, time.seconds);
    return json(200, { case: visibleCase(after) });
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return conflict();
    // Never log a message, request token or a DynamoDB exception containing it.
    return authErrorResponse(error) ?? json(503, { message: "Help is temporarily unavailable. Please try again." });
  }
}
