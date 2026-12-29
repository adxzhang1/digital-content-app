import { usernamePattern } from "@digital-content/core/profiles";
import { randomBytes } from "node:crypto";
import { GetCommand, TransactWriteCommand, type DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { isAccountId, isModeratorKey, mappingKey } from "../lib/account-mapping.js";
import { creatorKey } from "../lib/creator-search.js";
import { activeOwnerCondition, isActiveProfile } from "../lib/profile-state.js";

type Terminal = { print(line: string): void; ask(prompt: string): Promise<string> };

export function options(args: string[], env: NodeJS.ProcessEnv, privateTerminal: boolean) {
  if (!privateTerminal || args.length !== 1) throw new Error("Use a private interactive terminal.");
  const action = z.enum(["status", "grant", "revoke"]).parse(args[0]);
  const region = z.string().regex(/^[a-z]{2}(?:-[a-z]+)+-[0-9]+$/).parse(env.AWS_REGION);
  const account = z.string().regex(/^\d{12}$/).parse(env.AWS_ACCOUNT_ID);
  const users = env.USERS_TABLE_NAME;
  const stage = users?.match(/^DigitalContentApp-(dev|prod)-UsersTable[A-Za-z0-9-]+$/)?.[1];
  const profiles = env.PROFILES_TABLE_NAME;
  if (!stage || !profiles?.match(/^DigitalContentApp-(dev|prod)-ProfilesTable[A-Za-z0-9-]+$/) ||
      !profiles.startsWith("DigitalContentApp-" + stage + "-")) {
    throw new Error("Expected the Users and Profiles tables from a single Orbit stage.");
  }
  // Pin the actual request to the confirmed account even if the selected
  // credentials or default profile point to a different one.
  const prefix = `arn:aws:dynamodb:${region}:${account}:table/`;
  return { action, region, account, stage, users: prefix + users, profiles: prefix + profiles };
}

export async function administer(
  db: DynamoDBDocumentClient, config: ReturnType<typeof options>, terminal: Terminal
) {
  const { action, region, account, stage, users, profiles } = config;
  async function confirm(value: string) {
    if (await terminal.ask("Type " + value + " to confirm. ") === value) return true;
    terminal.print("Cancelled.");
    return false;
  }
  terminal.print(`Moderator access · ${action} · ${users} · ${profiles}`);
  if (!await confirm(`${stage} ${account} ${region}`)) return;
  const uid = await terminal.ask("Independently verified Firebase UID (Enter to cancel) ");
  if (!uid) return;
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) throw new Error("Invalid Firebase UID.");
  const mapping = mappingKey(uid);
  const { Item } = await db.send(new GetCommand({
    TableName: users, Key: mapping, ConsistentRead: true,
    ProjectionExpression: "userId, profileId, moderatorKey"
  }));
  if (!Item || !isAccountId(Item.userId, "u_") || !isAccountId(Item.profileId, "p_")) {
    throw new Error("Missing or invalid mapping.");
  }
  const { userId, profileId, moderatorKey } = Item;
  const present = moderatorKey !== undefined;
  const status = !present ? "absent" : isModeratorKey(moderatorKey) ? "present" : "invalid";
  terminal.print(`Firebase UID ${uid} · ${userId} · ${profileId} · moderator grant ${status}`);
  if (action === "status" || (action === "grant" ? present : !present)) return;

  const identity = "userId = :user AND profileId = :profile";
  const ids = { ":user": userId, ":profile": profileId };
  if (action === "revoke") {
    // Revocation must still work for suspended accounts and missing public
    // profiles. Never remove a replacement grant after a stale confirmation.
    if (!await confirm(`REVOKE ${uid} ${userId}`)) return;
    await db.send(new TransactWriteCommand({ TransactItems: [
      { Update: {
        TableName: users, Key: mapping,
        ConditionExpression: identity + " AND moderatorKey = :previous",
        ExpressionAttributeValues: { ...ids, ":previous": moderatorKey },
        UpdateExpression: "REMOVE moderatorKey"
      } }
    ] }));
    terminal.print("Moderator access revoked.");
    return;
  }

  const userKey = { PK: "USER#" + userId, SK: "METADATA" };
  const profileKey = creatorKey(profileId);
  const { Item: reverse } = await db.send(new GetCommand({
    TableName: users, Key: userKey, ConsistentRead: true,
    ProjectionExpression: "firebaseUid, userId, profileId"
  }));
  if (reverse?.firebaseUid !== uid || reverse.userId !== userId || reverse.profileId !== profileId) {
    throw new Error("Account identity changed.");
  }
  const { Item: profile } = await db.send(new GetCommand({
    TableName: profiles, Key: profileKey, ConsistentRead: true,
    ProjectionExpression: "userId, profileId, username, #state, deletedAt",
    ExpressionAttributeNames: { "#state": "status" }
  }));
  if (!isActiveProfile(profile, profileId) || profile.userId !== userId ||
      typeof profile.username !== "string" || !usernamePattern.test(profile.username)) {
    throw new Error("Active profile owner required.");
  }
  terminal.print("This gives the account private report access and the ability to moderate content.");
  if (!await confirm(`GRANT ${uid} @${profile.username}`)) return;
  const owner = activeOwnerCondition({ userId, profileId });
  await db.send(new TransactWriteCommand({ TransactItems: [
    { ConditionCheck: {
      TableName: users, Key: userKey,
      ConditionExpression: identity + " AND firebaseUid = :uid",
      ExpressionAttributeValues: { ...ids, ":uid": uid }
    } },
    { ConditionCheck: {
      TableName: profiles, Key: profileKey,
      ...owner,
      ConditionExpression: owner.ConditionExpression + " AND username = :name",
      ExpressionAttributeValues: { ...owner.ExpressionAttributeValues, ":name": profile.username }
    } },
    { Update: {
      TableName: users, Key: mapping,
      ConditionExpression: identity + " AND attribute_not_exists(moderatorKey)",
      UpdateExpression: "SET moderatorKey = :new",
      ExpressionAttributeValues: { ...ids, ":new": randomBytes(32).toString("hex") }
    } }
  ] }));
  terminal.print("Moderator access granted.");
}
