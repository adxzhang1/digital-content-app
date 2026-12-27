import { v7 as uuidv7 } from "uuid";
import type { OnboardedUser } from "./auth.js";
import { requireEnv } from "./env.js";
import { activeOwnerCondition } from "./profile-state.js";

// A cached authorizer identity alone cannot create new public interactions.
export function activeActorCheck(viewer: OnboardedUser) {
  return { ConditionCheck: {
    TableName: requireEnv("PROFILES_TABLE_NAME"),
    Key: { PK: "PROFILE#" + viewer.profileId, SK: "METADATA" },
    ...activeOwnerCondition(viewer)
  } };
}

export const activityIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const activityPrefix = "ACTIVITY#";
export const activityExpiry = (createdMs: number) => Math.floor(createdMs / 1000) + 60 * 86400;
export const inboxKey = (recipientId: string, id: string) => ({
  PK: "PROFILE#" + recipientId, SK: activityPrefix + id
});
export const readKey = (recipientId: string) => ({
  PK: "PROFILE#" + recipientId, SK: "ACTIVITY_READ"
});

type Activity =
  | { kind: "LIKE"; postId: string }
  | { kind: "FOLLOW" }
  | { kind: "COMMENT"; postId: string; commentId: string };

// Only call inside the transaction that creates the action. The action's
// marker carries this ID so a later re-follow can't revive the prior event.
export function newActivity(viewer: OnboardedUser, recipientId: string, action: Activity) {
  if (viewer.profileId === recipientId) return { activityId: undefined, writes: [] };
  const id = action.kind === "COMMENT" ? action.commentId : uuidv7();
  const now = Date.now();
  return {
    activityId: id,
    writes: [{ Put: {
      TableName: requireEnv("POSTS_TABLE_NAME"),
      Item: {
        ...inboxKey(recipientId, id),
        id,
        kind: action.kind,
        actorProfileId: viewer.profileId,
        actorUserId: viewer.userId,
        ...(action.kind !== "FOLLOW" && { postId: action.postId }),
        createdAt: new Date(now).toISOString(),
        expiresAt: activityExpiry(now)
      },
      ConditionExpression: "attribute_not_exists(PK)"
    } }]
  };
}

export function removeActivity(recipientId: string, id: unknown) {
  if (typeof id !== "string" || !activityIdPattern.test(id)) return [];
  return [{ Delete: {
    TableName: requireEnv("POSTS_TABLE_NAME"),
    Key: inboxKey(recipientId, id)
  } }];
}
