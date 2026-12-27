import assert from "node:assert/strict";
import test from "node:test";
import { GetCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { AuthError } from "./auth.js";
import { documentClient } from "./dynamodb.js";
import { requireModerator } from "./moderator.js";

Object.assign(process.env, { USERS_TABLE_NAME: "users", PROFILES_TABLE_NAME: "profiles" });

const owner = { userId: "u_one", profileId: "p_one" };
const user = { ...owner, firebaseUid: "person", emailVerified: true };
const grant = "b2".repeat(32);
const mapping = { ...owner, moderatorKey: grant };
const profile = { ...owner, username: "tester", displayName: "Tester" };
type Row = Record<string, unknown>;

function event(identity?: Row) {
  return {
    requestContext: { authorizer: { lambda: identity } },
    headers: { canModerate: "true" },
    body: JSON.stringify({ moderatorKey: grant })
  } as unknown as APIGatewayProxyEventV2;
}

const denied = (status: number) => (error: unknown) =>
  error instanceof AuthError && error.statusCode === status && !error.message.includes(grant);

test("moderation requires an authenticated, onboarded and verified account before any reads", async t => {
  const read = t.mock.method(documentClient, "send", () => assert.fail("Unexpected read"));
  await assert.rejects(requireModerator(event()), denied(401));
  await assert.rejects(requireModerator(event({ firebaseUid: "person", emailVerified: true })), denied(403));
  for (const emailVerified of [false, undefined, "true", 1]) {
    await assert.rejects(requireModerator(event({ ...user, canModerate: true, emailVerified })), denied(403));
  }
  assert.equal(read.mock.callCount(), 0);
});

test("a fresh grant works immediately and pins both identity and active ownership in decisions", async t => {
  const read = t.mock.method(documentClient, "send", async (cmd: GetCommand) => {
    assert.ok(cmd instanceof GetCommand);
    assert.equal(cmd.input.ConsistentRead, true);
    return { Item: cmd.input.TableName === "users" ? mapping : profile };
  });
  const access = await requireModerator(event(user));
  assert.deepEqual(access.user, user);
  assert.equal(access.key.toString("hex"), grant);
  assert.equal(read.mock.callCount(), 2);
  const [identity, active] = access.checks;
  assert.equal(access.checks.length, 2);
  for (const [i, condition] of [identity.ConditionCheck!, active.ConditionCheck!].entries()) {
    const { TableName, Key } = (read.mock.calls[i].arguments[0] as GetCommand).input;
    assert.equal(condition.TableName, i ? "profiles" : "users");
    assert.deepEqual(condition.Key, { PK: i ? "PROFILE#p_one" : "FIREBASE_UID#person", SK: "METADATA" });
    assert.equal(TableName, condition.TableName);
    assert.deepEqual(Key, condition.Key);
  }
  assert.match(identity.ConditionCheck!.ConditionExpression!, /userId = :user AND profileId = :profile AND moderatorKey = :grant/);
  assert.deepEqual(identity.ConditionCheck!.ExpressionAttributeValues, {
    ":user": owner.userId, ":profile": owner.profileId, ":grant": grant
  });
  assert.match(active.ConditionCheck!.ConditionExpression!, /attribute_not_exists\(deletedAt\)/);
  assert.match(active.ConditionCheck!.ConditionExpression!, /attribute_not_exists\(#state\) OR #state = :active/);
  assert.deepEqual(active.ConditionCheck!.ExpressionAttributeValues, {
    ":ownerUser": owner.userId, ":ownerProfile": owner.profileId, ":active": "ACTIVE"
  });
});

test("revocation, reassignment and suspension override a cached positive hint", async t => {
  let identity: Row | undefined;
  let current: Row | undefined;
  const request = event({ ...user, canModerate: true });
  t.mock.method(documentClient, "send", async (cmd: GetCommand) => {
    if (cmd.input.TableName === "users") return { Item: identity };
    return { Item: current };
  });
  current = profile;
  for (identity of [
    undefined, owner, { ...mapping, profileId: "p_other" }, { ...mapping, userId: "u_other" },
    { ...owner, moderatorKey: grant + "00" }, { ...owner, moderatorKey: "bad" }
  ]) await assert.rejects(requireModerator(request), denied(403));
  identity = mapping;
  for (current of [
    undefined, { ...profile, userId: "u_other" }, { ...profile, profileId: "p_other" },
    { ...profile, deletedAt: null }, { ...profile, status: "SUSPENDED" }, { ...profile, status: null }
  ]) await assert.rejects(requireModerator(request), denied(403));
});

test("/me treats moderation as an optional active-owner menu hint and never returns grant data", async t => {
  const { handler } = await import("../handlers/get-current-user.js");
  let current: Row = profile;
  t.mock.method(documentClient, "send", async () => ({ Item: { ...current, moderatorKey: grant } }));
  const hinted = { ...user, canModerate: true };
  async function hint(identity: Row, expected: boolean) {
    const response = await handler(event(identity));
    assert.equal(response.statusCode, 200);
    assert.equal(response.body!.includes(grant), false);
    const data = JSON.parse(response.body!).user;
    assert.equal(Object.hasOwn(data, "canModerate"), expected);
    if (expected) assert.equal(data.canModerate, true);
  }
  await hint(hinted, true);
  await hint(user, false);
  await hint({ ...hinted, emailVerified: false }, false);
  await hint({ ...user, canModerate: "true" }, false);
  current = { ...profile, status: "ACTIVE" };
  await hint(hinted, true);
  current = { ...profile, status: "SUSPENDED" };
  await hint(hinted, false);
  current = { ...profile, deletedAt: "today" };
  await hint(hinted, false);
});
