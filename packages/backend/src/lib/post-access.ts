import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { batchRead } from "./batch-read.js";
import { requireOnboardedUser, type OnboardedUser } from "./auth.js";
import { billingMode, isMember, membershipKey } from "./entitlements.js";
import { requireEnv } from "./env.js";
import { visibilityOf } from "./post-visibility.js";

export { visibilityOf };

type RawPost = Record<string, unknown>;
type Viewer = OnboardedUser | undefined;

// Only trust the route matched by API Gateway. Public routes deliberately
// ignore any caller-supplied account information, even for a signed-in user.
export function postViewer(event: APIGatewayProxyEventV2): Viewer {
  return event.routeKey?.startsWith("GET /public/profiles/")
    ? undefined
    : requireOnboardedUser(event);
}

async function readGrants(userId: string, requested: Set<string>) {
  const grants = new Set<string>();
  if (!requested.size) return grants;
  const table = requireEnv("SUBSCRIPTIONS_TABLE_NAME");
  const PK = `USER#${userId}`;
  const keys = Array.from(requested, SK => ({ PK, SK }));
  for (const grant of await batchRead(table, keys)) {
    const { SK } = grant;
    if (grant.PK !== PK || typeof SK !== "string" || !requested.has(SK)) continue;
    if (SK.startsWith("SUBSCRIPTION#") ? grant.status === "ACTIVE" : isMember(grant)) {
      grants.add(SK);
    }
  }
  return grants;
}

// Callers must separately verify post status and ownership of the parent
// profile. One strongly consistent batch serves a whole page of posts.
export async function batchPostAccess(viewer: Viewer, posts: RawPost[]): Promise<boolean[]> {
  const requested = new Set<string>();
  const checks = posts.map(post => {
    const { profileId } = post;
    if (typeof profileId !== "string" || !profileId) return false;
    if (viewer?.profileId === profileId) return true;
    if (post.visibility === "PUBLIC") return true;
    if (!viewer) return false;
    if (visibilityOf(post) === "SIGNED_IN") return true;
    if (post.visibility !== "FOLLOWERS" && post.visibility !== "MEMBERS") return false;
    const keys = billingMode() ? [membershipKey(viewer.userId, profileId).SK] : [];
    if (post.visibility === "FOLLOWERS") keys.push(`SUBSCRIPTION#${profileId}`);
    for (const key of keys) requested.add(key);
    return keys;
  });
  const grants = viewer ? await readGrants(viewer.userId, requested) : new Set<string>();
  return checks.map(check =>
    typeof check === "boolean" ? check : check.some(key => grants.has(key))
  );
}

export async function canViewPost(viewer: Viewer, post: RawPost): Promise<boolean> {
  return (await batchPostAccess(viewer, [post]))[0];
}
