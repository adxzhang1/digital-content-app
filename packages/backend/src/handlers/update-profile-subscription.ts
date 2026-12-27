import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2
} from "aws-lambda";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { activeActorCheck, newActivity, removeActivity } from "../lib/activity.js";
import {
  authErrorResponse,
  requireOnboardedUser
} from "../lib/auth.js";
import { documentClient } from "../lib/dynamodb.js";
import { requireEnv } from "../lib/env.js";
import { json } from "../lib/http.js";
import { getProfileById } from "../lib/profiles.js";

const profilesTableName = requireEnv("PROFILES_TABLE_NAME");
const subscriptionsTableName = requireEnv("SUBSCRIPTIONS_TABLE_NAME");

export async function handler(
  event: APIGatewayProxyEventV2
): Promise<APIGatewayProxyStructuredResultV2> {
  let authenticatedUser;

  try {
    authenticatedUser = requireOnboardedUser(event);
  } catch (error) {
    const response = authErrorResponse(error);

    if (response) {
      return response;
    }

    throw error;
  }

  const profileId = event.pathParameters?.profileId?.trim();

  if (!profileId || !/^[a-zA-Z0-9_-]{1,100}$/.test(profileId)) {
    return json(400, {
      code: "PROFILE_ID_REQUIRED",
      message: "Profile ID is required."
    });
  }

  const targetProfileId = profileId;

  const key = {
    PK: `USER#${authenticatedUser.userId}`,
    SK: `SUBSCRIPTION#${targetProfileId}`
  };

  // An unfollow acts only on the viewer's own marker. It reveals nothing
  // about a creator whose profile has since become unavailable.
  if (event.requestContext.http.method === "DELETE") {
    const readSubscription = () => documentClient.send(new GetCommand({
      TableName: subscriptionsTableName, Key: key, ConsistentRead: true
    }));
    const { Item } = await readSubscription();
    if (!Item) return json(200, { subscribed: false });

    // Bind removal to the original follow. An overlapping re-follow may
    // already have put a different marker in this subscription slot.
    const id = Item.activityId;
    try {
      await documentClient.send(new TransactWriteCommand({
        TransactItems: [
          { Delete: {
            TableName: subscriptionsTableName, Key: key,
            ConditionExpression: id ? "activityId = :id" : "attribute_not_exists(activityId)",
            ExpressionAttributeValues: id ? { ":id": id } : undefined
          } },
          ...removeActivity(targetProfileId, id)
        ]
      }));
    } catch (error) {
      if (!(error instanceof TransactionCanceledException) ||
          error.CancellationReasons?.[0]?.Code !== "ConditionalCheckFailed") throw error;
      const latest = await readSubscription();
      return json(200, { subscribed: latest.Item?.status === "ACTIVE" });
    }
    return json(200, { subscribed: false });
  }

  if (!await getProfileById(profilesTableName, profileId)) {
    return json(404, {
      code: "PROFILE_NOT_FOUND",
      message: "Profile not found."
    });
  }
  if (targetProfileId === authenticatedUser.profileId) {
    return json(400, {
      code: "CANNOT_SUBSCRIBE_TO_SELF",
      message: "You cannot subscribe to your own profile."
    });
  }

  const now = new Date().toISOString();
  const activity = newActivity(authenticatedUser, targetProfileId, { kind: "FOLLOW" });
  try {
    await documentClient.send(new TransactWriteCommand({
      TransactItems: [
        { Update: {
          TableName: subscriptionsTableName,
          Key: key,
          ConditionExpression: "attribute_not_exists(#status) OR #status <> :active",
          UpdateExpression:
            "SET subscriberUserId = :user, targetProfileId = :target, #status = :active, " +
            "createdAt = :now, updatedAt = :now, activityId = :id",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: {
            ":user": authenticatedUser.userId, ":target": targetProfileId, ":active": "ACTIVE",
            ":id": activity.activityId, ":now": now
          }
        } },
        ...activity.writes,
        activeActorCheck(authenticatedUser)
      ]
    }));
  } catch (error) {
    if (error instanceof TransactionCanceledException &&
        error.CancellationReasons?.[2]?.Code === "ConditionalCheckFailed") {
      return json(403, { code: "PROFILE_INACTIVE", message: "An active profile is required to follow a creator." });
    }
    // An already active subscription is a successful, idempotent PUT.
    if (!(error instanceof TransactionCanceledException) ||
        error.CancellationReasons?.[0]?.Code !== "ConditionalCheckFailed") throw error;
  }

  return json(200, { subscribed: true });
}
