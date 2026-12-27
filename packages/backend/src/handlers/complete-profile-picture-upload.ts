import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2
} from "aws-lambda";
import { z } from "zod";
import {
  authErrorResponse,
  requireVerifiedCreator
} from "../lib/auth.js";
import { requireEnv } from "../lib/env.js";
import { json, parseJsonBody } from "../lib/http.js";
import { queueMedia, queueProblem } from "../lib/media-handoff.js";
import { hasActiveOwner } from "../lib/profiles.js";

const profilesTableName = requireEnv("PROFILES_TABLE_NAME");
const profilePictureProcessingQueueUrl = requireEnv(
  "PROFILE_PICTURE_PROCESSING_QUEUE_URL"
);

const completeProfilePictureSchema = z.object({
  imageId: z.string().trim().min(1, "Image id is required.")
});

export async function handler(
  event: APIGatewayProxyEventV2
): Promise<APIGatewayProxyStructuredResultV2> {
  let authenticatedUser;

  try {
    authenticatedUser = requireVerifiedCreator(event);
  } catch (error) {
    const response = authErrorResponse(error);

    if (response) {
      return response;
    }

    throw error;
  }

  let body: unknown;

  try {
    body = parseJsonBody(event);
  } catch {
    return json(400, {
      code: "INVALID_JSON",
      message: "Request body must be valid JSON."
    });
  }

  const parsedBody = completeProfilePictureSchema.safeParse(body);

  if (!parsedBody.success) {
    return json(400, {
      code: "INVALID_PROFILE_PICTURE",
      message:
        parsedBody.error.issues[0]?.message ?? "Invalid profile picture payload."
    });
  }

  const { imageId } = parsedBody.data;
  if (!await hasActiveOwner(profilesTableName, authenticatedUser)) {
    return json(404, { code: "PROFILE_NOT_FOUND", message: "Profile not found." });
  }
  const updatedAt = new Date().toISOString();
  const profileId = authenticatedUser.profileId;
  const result = await queueMedia({
    table: profilesTableName, queue: profilePictureProcessingQueueUrl,
    job: { profileId, imageId }, owner: profileId,
    condition: "imageId = :image AND (attribute_not_exists(userId) OR userId = :user) AND " +
      "(uploadExpiresAt > :now OR (attribute_not_exists(uploadExpiresAt) AND createdAt > :cutoff))",
    assignments: "userId = :user, updatedAt = :updatedAt",
    values: {
      ":image": imageId, ":user": authenticatedUser.userId,
      ":cutoff": new Date(Date.now() - 3600_000).toISOString(), ":updatedAt": updatedAt
    }
  });
  if (result.status === "conflict") {
    return json(404, { code: "PROFILE_PICTURE_NOT_FOUND", message: "Profile picture not found." });
  }
  if (result.status !== "queued") return queueProblem(result.status);

  return json(202, { profilePicture: { imageId, profileId, status: "PROCESSING", updatedAt } });
}
