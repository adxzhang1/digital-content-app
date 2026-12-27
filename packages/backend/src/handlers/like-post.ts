import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2
} from "aws-lambda";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { activeActorCheck, newActivity, removeActivity } from "../lib/activity.js";
import { canViewPost } from "../lib/post-access.js";
import { reactionKeys, readViewerPost } from "../lib/post-reactions.js";
import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import {
  authErrorResponse,
  requireOnboardedUser
} from "../lib/auth.js";
import { documentClient } from "../lib/dynamodb.js";
import { requireEnv } from "../lib/env.js";
import { json } from "../lib/http.js";
import { getProfileByUsername } from "../lib/profiles.js";

const postsTableName = requireEnv("POSTS_TABLE_NAME");
const profilesTableName = requireEnv("PROFILES_TABLE_NAME");

const formatCount = (value: number) => new Intl.NumberFormat("en").format(value);

export async function handler(
  event: APIGatewayProxyEventV2
): Promise<APIGatewayProxyStructuredResultV2> {
  let viewer;
  try {
    viewer = requireOnboardedUser(event);
  } catch (error) {
    const response = authErrorResponse(error);

    if (response) {
      return response;
    }

    throw error;
  }

  const username = event.pathParameters?.username?.trim().toLowerCase();
  const postId = event.pathParameters?.postId;

  if (!username) {
    return json(400, {
      code: "USERNAME_REQUIRED",
      message: "Username is required."
    });
  }

  if (!postId) {
    return json(400, {
      code: "POST_ID_REQUIRED",
      message: "Post id is required."
    });
  }

  const profile = await getProfileByUsername(profilesTableName, username);

  if (!profile) {
    return json(404, {
      code: "PROFILE_NOT_FOUND",
      message: "Profile not found."
    });
  }

  const profileId = String(profile.profileId);

  const add = event.requestContext.http.method !== "DELETE";
  const { metadata, reaction } = reactionKeys(postId, viewer.userId);
  const TableName = postsTableName;
  const before = await readViewerPost(TableName, postId, viewer.userId);
  if (!before.post || before.post.profileId !== profileId || before.post.status !== "READY") {
    return json(404, { code: "POST_NOT_FOUND", message: "Post not found." });
  }
  if (!await canViewPost(viewer, before.post)) {
    return json(403, { code: "POST_LOCKED", message: "You cannot react to a locked post." });
  }
  if (before.liked === add) {
    const likeCount = Number(before.post.likeCount ?? 0);
    return json(200, { postId, liked: add, likeCount, likes: formatCount(likeCount) });
  }
  const activity = add ? newActivity(viewer, profileId, { kind: "LIKE", postId }) : undefined;
  try {
    await documentClient.send(new TransactWriteCommand({
      TransactItems: [
        { Update: {
          TableName,
          Key: metadata,
          UpdateExpression: "ADD likeCount :delta",
          ConditionExpression: "profileId = :profile AND #status = :ready" +
            (add ? "" : " AND likeCount >= :one"),
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: {
            ":profile": profileId,
            ":ready": "READY",
            ":delta": add ? 1 : -1,
            ...(!add && { ":one": 1 })
          }
        } },
        add
          ? { Put: {
              TableName,
              Item: { ...reaction, activityId: activity?.activityId },
              ConditionExpression: "attribute_not_exists(PK)"
            } }
          : { Delete: {
              TableName, Key: reaction,
              // A delayed unlike for a legacy marker must not delete a newer like.
              ConditionExpression: before.activityId
                ? "activityId = :id"
                : "attribute_exists(PK) AND attribute_not_exists(activityId)",
              ExpressionAttributeValues: before.activityId ? { ":id": before.activityId } : undefined
            } },
        ...(activity ? [...activity.writes, activeActorCheck(viewer)] : removeActivity(profileId, before.activityId))
      ]
    }));
  } catch (error) {
    if (activity && error instanceof TransactionCanceledException &&
        error.CancellationReasons?.[2 + activity.writes.length]?.Code === "ConditionalCheckFailed") {
      return json(403, { code: "PROFILE_INACTIVE", message: "An active profile is required to like a post." });
    }
    // A repeated request for the same state is a successful no-op.
    if (!(error instanceof TransactionCanceledException) ||
        !error.CancellationReasons?.some(reason => reason.Code === "ConditionalCheckFailed")) {
      throw error;
    }
  }

  const { post, liked } = await readViewerPost(TableName, postId, viewer.userId);
  if (!post || post.profileId !== profileId || post.status !== "READY") {
    return json(404, { code: "POST_NOT_FOUND", message: "Post not found." });
  }
  const likeCount = Number(post.likeCount ?? 0);
  return json(200, { postId, liked, likeCount, likes: formatCount(likeCount) });
}
