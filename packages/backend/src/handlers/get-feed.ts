import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { authErrorResponse, requireOnboardedUser, type OnboardedUser } from "../lib/auth.js";
import { batchRead } from "../lib/batch-read.js";
import { requireEnv } from "../lib/env.js";
import { feedIndexKeys } from "../lib/feed-index.js";
import { feedPage, parseFeedQuery, type Candidate } from "../lib/feed-page.js";
import { json } from "../lib/http.js";
import { getMediaSigningConfig } from "../lib/media-config.js";
import { batchPostAccess } from "../lib/post-access.js";
import { toPostResponse } from "../lib/posts.js";
import { activeProfiles, toProfileResponse } from "../lib/profiles.js";

async function hydrate(candidates: Candidate[], viewer?: OnboardedUser) {
  // Index results can lag deletes or changes in visibility. Authorize and sign
  // only from current base records. BatchGet does not preserve request order.
  const keys = candidates.flatMap(({ PK }) => [
    { PK, SK: "METADATA" },
    ...(viewer ? [
      { PK, SK: `LIKE#${viewer.userId}` },
      { PK: `USER#${viewer.userId}`, SK: `SAVED#${PK.slice("POST#".length)}` }
    ] : [])
  ]);
  const rows = await batchRead(requireEnv("POSTS_TABLE_NAME"), keys);
  const byKey = new Map(rows.filter(row => row.SK === "METADATA").map(row => [row.PK, row]));
  const liked = new Set(rows.filter(row => viewer && row.SK === `LIKE#${viewer.userId}`).map(row => row.PK));
  const saved = new Set(rows.filter(row => viewer && row.PK === `USER#${viewer.userId}`).map(row => row.SK));
  const posts = candidates.flatMap(({ PK, sort, partition }) => {
    const post = byKey.get(PK);
    if (!post || post.status !== "READY" || typeof post.profileId !== "string" ||
        PK !== `POST#${post.postId}`) return [];
    const expected = feedIndexKeys(post);
    if (!expected || expected.GSI2SK !== sort || post.GSI2SK !== sort ||
      post.GSI2PK !== expected.GSI2PK) return [];
    if (partition !== expected.GSI2PK && partition !== `PROFILE#${post.profileId}`) return [];
    return [post];
  });

  const profileIds = posts.map(post => String(post.profileId));
  const [creators, access] = await Promise.all([
    activeProfiles(requireEnv("PROFILES_TABLE_NAME"), profileIds),
    batchPostAccess(viewer, posts)
  ]);
  const signing = getMediaSigningConfig();
  const profiles = new Map(await Promise.all(creators.map(async creator => {
    const profile = await toProfileResponse(creator, signing, "small");
    // Profile totals are computed by the profile endpoint. Stored creation
    // defaults can be stale.
    return [creator.profileId, { ...profile, counts: undefined }] as const;
  })));
  return Promise.all(posts.flatMap((post, index) => {
    const profile = profiles.get(profileIds[index]);
    if (!profile) return [];
    const locked = !access[index];
    const visible = locked ? { ...post, media: [], caption: "", likeCount: 0 } : post;
    return [toPostResponse(visible, signing).then(detail => ({
      ...detail,
      profile,
      locked,
      visibility: post.visibility,
      mediaCount: Array.isArray(post.media) ? post.media.length : 0,
      commentCount: locked ? 0 : Number(post.commentCount ?? 0),
      saved: !locked && saved.has(`SAVED#${post.postId}`),
      liked: !locked && liked.has(post.PK)
    }))];
  }));
}

export async function handler(
  event: APIGatewayProxyEventV2
): Promise<APIGatewayProxyStructuredResultV2> {
  let viewer: OnboardedUser | undefined;
  // Only the explicit public route can skip authentication, and it always
  // renders the anonymous view even if the client sends credentials.
  if (event.routeKey !== "GET /discover") {
    try {
      viewer = requireOnboardedUser(event);
    } catch (error) {
      const denied = authErrorResponse(error);
      if (denied) return denied;
      throw error;
    }
  }
  const query = parseFeedQuery(event.queryStringParameters, Boolean(viewer));
  if (!query) return json(400, { code: "INVALID_QUERY", message: "Invalid feed options." });
  const { candidates, nextCursor, followingPage } = await feedPage(query, viewer?.userId);
  const posts = candidates.length ? await hydrate(candidates, viewer) : [];
  const response = json(200, { posts, nextCursor, followingPage });
  return {
    ...response,
    headers: {
      ...response.headers,
      "cache-control": viewer ? "private, no-store" : "public, max-age=15"
    }
  };
}
