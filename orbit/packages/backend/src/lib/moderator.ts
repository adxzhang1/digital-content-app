import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { GetCommand, type TransactWriteCommandInput } from "@aws-sdk/lib-dynamodb";
import { isModeratorKey, mappingKey } from "./account-mapping.js";
import { AuthError, requireOnboardedUser, type OnboardedUser } from "./auth.js";
import { documentClient } from "./dynamodb.js";
import { requireEnv } from "./env.js";
import { activeOwnerCondition } from "./profile-state.js";
import { hasActiveOwner } from "./profiles.js";

/** Internal only. The key and transaction inputs must never be logged or serialized to the client. */
export type Moderator = {
  user: OnboardedUser;
  key: Buffer;
  checks: NonNullable<TransactWriteCommandInput["TransactItems"]>;
};

function denied() {
  return new AuthError(403, "MODERATOR_REQUIRED", "Moderator access is required.");
}

export async function requireModerator(event: APIGatewayProxyEventV2): Promise<Moderator> {
  const user = requireOnboardedUser(event);
  if (user.emailVerified !== true) throw denied();

  // The authorizer hint can be a minute old in either direction. Check
  // this exact Firebase mapping on every request, even for inbox reads.
  const users = requireEnv("USERS_TABLE_NAME");
  const profiles = requireEnv("PROFILES_TABLE_NAME");
  const mapping = mappingKey(user.firebaseUid);
  const { Item } = await documentClient.send(new GetCommand({
    TableName: users, Key: mapping, ConsistentRead: true
  }));
  if (Item?.userId !== user.userId || Item.profileId !== user.profileId ||
      !isModeratorKey(Item.moderatorKey)) throw denied();
  if (!await hasActiveOwner(profiles, user)) throw denied();

  // Pin the reviewed grant in the decision transaction. A revoke followed
  // by a new grant must also invalidate decisions from the prior grant.
  return {
    user,
    key: Buffer.from(Item.moderatorKey, "hex"),
    checks: [
      { ConditionCheck: {
        TableName: users, Key: mapping,
        ConditionExpression: "userId = :user AND profileId = :profile AND moderatorKey = :grant",
        ExpressionAttributeValues: {
          ":user": user.userId, ":profile": user.profileId, ":grant": Item.moderatorKey
        }
      } },
      { ConditionCheck: {
        TableName: profiles, Key: { PK: "PROFILE#" + user.profileId, SK: "METADATA" },
        ...activeOwnerCondition(user)
      } }
    ]
  };
}
