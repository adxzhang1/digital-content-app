import { recordIdPattern } from "@digital-content/core/ids";
import { requireOnboardedUser, withAuthErrors } from "../lib/auth.js";
import { requireEnv } from "../lib/env.js";
import { followedCreators } from "../lib/follows.js";
import { json } from "../lib/http.js";
import { getMediaSigningConfig } from "../lib/media-config.js";
import { activeProfiles, toProfileResponse } from "../lib/profiles.js";

export const handler = withAuthErrors(async event => {
  const viewer = requireOnboardedUser(event);

  const cursor = event.queryStringParameters?.cursor;
  if (cursor !== undefined && !recordIdPattern.test(cursor)) {
    return json(400, { code: "INVALID_CURSOR", message: "Invalid page cursor." });
  }
  const { profileIds, nextCursor } = await followedCreators(viewer.userId, 60, cursor);
  const creators = await activeProfiles(requireEnv("PROFILES_TABLE_NAME"), profileIds);
  const byId = new Map(creators.map(profile => [profile.profileId, profile]));
  const signing = getMediaSigningConfig();
  const profiles = await Promise.all(profileIds.flatMap(id => {
    const profile = byId.get(id);
    return profile ? [toProfileResponse(profile, signing, "small")] : [];
  }));

  return json(200, { profiles, nextCursor });
});
