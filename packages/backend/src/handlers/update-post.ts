import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { authErrorResponse, requireOnboardedUser } from "../lib/auth.js";
import { documentClient } from "../lib/dynamodb.js";
import { requireEnv } from "../lib/env.js";
import { json, parseJsonBody } from "../lib/http.js";
import { getProfileByUsername } from "../lib/profiles.js";
import { publicPreviewOf, publicPreviewSchema } from "../lib/public-preview.js";

const editSchema = z.strictObject({
  caption: z.string().trim().max(2200, "Caption must be at most 2,200 characters.").optional(),
  publicPreview: publicPreviewSchema.optional()
}).refine(edit => edit.caption !== undefined || edit.publicPreview !== undefined, {
  message: "Supply a caption or a public preview."
});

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
    return json(400, {
      code: "INVALID_POST", message: parsed.error?.issues[0]?.message ?? "Invalid post."
    });
  }

  const profile = await getProfileByUsername(requireEnv("PROFILES_TABLE_NAME"), username);
  if (profile?.profileId !== viewer.profileId) {
    return json(403, { code: "EDIT_DENIED", message: "Only the creator can edit this post." });
  }

  const { caption, publicPreview } = parsed.data;
  const updatedAt = new Date().toISOString();
  const changes = ["updatedAt = :now"];
  if (caption !== undefined) changes.push("caption = :caption");
  if (publicPreview) changes.push("publicPreview = :publicPreview");
  const remove = publicPreview === "" ? " REMOVE publicPreview" : "";

  // Check the stored audience in the same write. Omitting either field
  // leaves it untouched, including edits from older caption-only clients.
  try {
    const { Attributes: post } = await documentClient.send(new UpdateCommand({
      TableName: requireEnv("POSTS_TABLE_NAME"),
      Key: { PK: `POST#${postId}`, SK: "METADATA" },
      ConditionExpression: "profileId = :owner AND #status = :ready" +
        (publicPreview ? " AND #visibility IN (:followers, :members)" : ""),
      UpdateExpression: "SET " + changes.join(", ") + remove + " ADD version :one",
      ExpressionAttributeNames: { "#status": "status", ...(publicPreview && { "#visibility": "visibility" }) },
      ExpressionAttributeValues: {
        ":owner": viewer.profileId, ":ready": "READY", ":now": updatedAt, ":one": 1,
        ...(caption !== undefined && { ":caption": caption }),
        ...(publicPreview && { ":publicPreview": publicPreview, ":followers": "FOLLOWERS", ":members": "MEMBERS" })
      },
      ReturnValues: "ALL_NEW"
    }));
    return json(200, { post: {
      postId, updatedAt, caption: String(post?.caption ?? caption ?? ""),
      publicPreview: post && publicPreviewOf(post)
    } });
  } catch (error) {
    if (error instanceof Error && error.name === "ConditionalCheckFailedException") {
      if (publicPreview) return json(400, {
        code: "INVALID_POST", message: "Only your published follower and member posts can have a public preview."
      });
      return json(404, { code: "POST_NOT_FOUND", message: "Post not found." });
    }
    throw error;
  }
}
