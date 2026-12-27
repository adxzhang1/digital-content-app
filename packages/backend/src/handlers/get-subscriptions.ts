import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { authErrorResponse, requireOnboardedUser } from "../lib/auth.js";
import { batchRead } from "../lib/batch-read.js";
import { requireEnv } from "../lib/env.js";
import { followedCreators, profileIdPattern } from "../lib/follows.js";
import { json } from "../lib/http.js";
import { getMediaSigningConfig } from "../lib/media-config.js";
import { toProfileResponse } from "../lib/profiles.js";

export async function handler(
  event: APIGatewayProxyEventV2
): Promise<APIGatewayProxyStructuredResultV2> {
  let viewer;
  try {
    viewer = requireOnboardedUser(event);
  } catch (error) {
    const response = authErrorResponse(error);
    if (response) return response;
    throw error;
  }

  const cursor = event.queryStringParameters?.cursor;
  if (cursor !== undefined && !profileIdPattern.test(cursor)) {
    return json(400, { code: "INVALID_CURSOR", message: "Invalid page cursor." });
  }
  const { profileIds, nextCursor } = await followedCreators(viewer.userId, 60, cursor);
  const creators = await batchRead(requireEnv("PROFILES_TABLE_NAME"),
    profileIds.map(id => ({ PK: `PROFILE#${id}`, SK: "METADATA" })));
  const byId = new Map(creators.map(profile => [profile.profileId, profile]));
  const signing = getMediaSigningConfig();
  const profiles = await Promise.all(profileIds.flatMap(id => {
    const profile = byId.get(id);
    return profile ? [toProfileResponse(profile, signing, "small")] : [];
  }));

  return json(200, { profiles, nextCursor });
}
