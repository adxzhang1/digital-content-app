export type ProfileRecord = Record<string, unknown> & { profileId: string };

// Older profiles have no lifecycle fields. Unknown states fail closed.
export function isActiveProfile(
  row: Record<string, unknown> | undefined,
  profileId: unknown
): row is ProfileRecord {
  return typeof profileId === "string" && !!profileId && row?.profileId === profileId &&
    row.deletedAt === undefined && (row.status === undefined || row.status === "ACTIVE");
}

export function activeProfileCondition(profileId: string) {
  return {
    ConditionExpression: "profileId = :ownerProfile AND " +
      "attribute_not_exists(deletedAt) AND (attribute_not_exists(#state) OR #state = :active)",
    ExpressionAttributeNames: { "#state": "status" },
    ExpressionAttributeValues: { ":ownerProfile": profileId, ":active": "ACTIVE" }
  };
}

// Also check ownership on authenticated writes made under a cached identity.
export function activeOwnerCondition(owner: { profileId: string; userId: string }) {
  const profile = activeProfileCondition(owner.profileId);
  return {
    ...profile,
    ConditionExpression: profile.ConditionExpression + " AND userId = :ownerUser",
    ExpressionAttributeValues: { ...profile.ExpressionAttributeValues, ":ownerUser": owner.userId }
  };
}
