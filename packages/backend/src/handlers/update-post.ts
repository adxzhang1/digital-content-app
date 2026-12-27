import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { authErrorResponse, requireOnboardedUser } from "../lib/auth.js";
import { documentClient } from "../lib/dynamodb.js";
import { requireEnv } from "../lib/env.js";
import { json, parseJsonBody } from "../lib/http.js";
import { getProfileByUsername } from "../lib/profiles.js";

const editSchema = z.strictObject({ caption: z.string().trim().max(2200) });

export async function handler(event: APIGatewayProxyEventV2) {
  let viewer;
  try {
    viewer = requireOnboardedUser(event);
  } catch (error) {
    const response = authErrorResponse(error);
    if (response) return response;
    throw error;
  }

  let body: unknown;
  try {
    body = parseJsonBody(event);
  } catch {
    return json(400, { code: "INVALID_JSON", message: "Request body must be valid JSON." });
  }
  const parsed = editSchema.safeParse(body);
  const username = event.pathParameters?.username?.trim().toLowerCase();
  const postId = event.pathParameters?.postId;
  if (!username || !postId || !parsed.success) {
    return json(400, { code: "INVALID_POST", message: "Supply a caption of up to 2,200 characters." });
  }

  const profile = await getProfileByUsername(requireEnv("PROFILES_TABLE_NAME"), username);
  if (profile?.profileId !== viewer.profileId) {
    return json(403, { code: "EDIT_DENIED", message: "Only the creator can edit this post." });
  }

  const { caption } = parsed.data;
  const updatedAt = new Date().toISOString();
  try {
    await documentClient.send(new UpdateCommand({
      TableName: requireEnv("POSTS_TABLE_NAME"),
      Key: { PK: `POST#${postId}`, SK: "METADATA" },
      ConditionExpression: "profileId = :owner AND #status = :ready",
      UpdateExpression: "SET caption = :caption, updatedAt = :now ADD version :one",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: {
        ":owner": viewer.profileId, ":ready": "READY", ":caption": caption,
        ":now": updatedAt, ":one": 1
      }
    }));
  } catch (error) {
    if (error instanceof Error && error.name === "ConditionalCheckFailedException") {
      return json(404, { code: "POST_NOT_FOUND", message: "Post not found." });
    }
    throw error;
  }
  return json(200, { post: { postId, caption, updatedAt } });
}
