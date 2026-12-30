import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test, { type TestContext } from "node:test";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { BatchGetCommand, GetCommand, QueryCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { SSMClient } from "@aws-sdk/client-ssm";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { documentClient } from "../lib/dynamodb.js";
import { handler } from "./search-creators.js";

Object.assign(process.env, {
  USERS_TABLE_NAME: "users", PROFILES_TABLE_NAME: "profiles",
  MEDIA_BASE_URL: "https://cdn.test", MEDIA_SIGNING_KEY_PAIR_ID: "test",
  MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME: "test"
});

function search(q: string, cursor?: string, limit?: string) {
  return handler({ queryStringParameters: { q, cursor, limit } } as unknown as APIGatewayProxyEventV2);
}

type Row = Record<string, unknown>;
const alias = (name: string) => ({
  PK: "USERNAME#" + name, SK: "METADATA", profileId: "p_" + name
});
const profile = (name: string) => ({
  PK: "PROFILE#p_" + name, SK: "METADATA", profileId: "p_" + name,
  username: name, displayName: name.toUpperCase(), bio: "Artist",
  userId: "private-id", email: "personal@example.org", counts: { posts: 1 }
});

function directory(t: TestContext, names: string[], rows: Row[]) {
  return t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      assert.equal(command.input.ConsistentRead, true);
      assert.equal(command.input.TableName, "profiles");
      return { Item: rows.find(row => row.PK === command.input.Key?.PK) };
    }
    if (command instanceof BatchGetCommand) {
      const request = command.input.RequestItems!.profiles;
      assert.ok(request.ConsistentRead);
      assert.ok(request.Keys!.length <= 24);
      return { Responses: { profiles: rows.filter(row =>
        request.Keys!.some(key => row.PK === key.PK && row.SK === key.SK)
      ).reverse() } };
    }
    assert.ok(command instanceof QueryCommand);
    const input = command.input;
    assert.equal(input.TableName, "profiles");
    assert.equal(input.IndexName, undefined);
    assert.ok(input.ConsistentRead);
    assert.equal(input.KeyConditionExpression, "PK = :partition AND begins_with(SK, :prefix)");
    assert.equal(input.ExpressionAttributeValues![":partition"], "SEARCH#ar");
    assert.ok(input.Limit && input.Limit <= 13);
    const after = input.ExclusiveStartKey?.SK ?? "";
    if (after) assert.equal(input.ExclusiveStartKey!.PK, "SEARCH#ar");
    const items = names.map(name => ({ SK: "USERNAME#" + name, profileId: "p_" + name }))
      .filter(item => item.SK.startsWith(input.ExpressionAttributeValues![":prefix"]) && item.SK > after);
    return { Items: items.slice(0, input.Limit) };
  });
}

test("invalid queries and cross-prefix cursors are rejected without a database call", async t => {
  const send = directory(t, [], []);
  for (const q of ["", "a", "-abc", "AR", "@art", "art*", "a/b", "a".repeat(33)]) {
    assert.equal((await search(q)).statusCode, 400);
  }
  for (const cursor of ["", "mary", "ar-", "ar#name", "USERNAME#aria"]) {
    assert.equal((await search("ar", cursor)).statusCode, 400);
  }
  for (const limit of ["0", "13", "1.5", "-1"]) {
    assert.equal((await search("ar", undefined, limit)).statusCode, 400);
  }
  assert.equal(send.mock.callCount(), 0);
});

test("legacy exact hits precede prefix matches without losing the next page", async t => {
  const names = ["aria", "aria-one", "aria-two", "aria-z"];
  const send = directory(t, names.slice(1), names.flatMap(name => [alias(name), profile(name)]));
  const first = JSON.parse((await search("aria", undefined, "1")).body!);
  assert.deepEqual(first, {
    profiles: [{ profileId: "p_aria", username: "aria", displayName: "ARIA", bio: "Artist" }],
    nextCursor: "aria"
  });
  const next = JSON.parse((await search("aria", first.nextCursor)).body!);
  assert.deepEqual(next.profiles.map((row: Row) => row.username), names.slice(1));
  assert.equal(next.nextCursor, undefined);
  assert.equal(send.mock.calls.filter(call => call.arguments[0] instanceof GetCommand).length, 1);
});

test("an indexed exact match is returned once with only the small signed avatar and public fields", async t => {
  t.mock.method(SSMClient.prototype, "send", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    return { Parameter: { Value: privateKey.export({ format: "pem", type: "pkcs8" }) } };
  });
  directory(t, ["aria"], [alias("aria"), {
    ...profile("aria"),
    image: {
      imageId: "avatar", processedKey: "profiles/processed/p_aria/main.webp",
      thumbnail: { key: "profiles/processed/p_aria/small.webp", width: 160, height: 160 }
    }
  }]);
  const response = await search("aria");
  assert.doesNotMatch(response.body!, /email|personal|private-id|counts|main\.webp|processedKey/);
  const { profiles } = JSON.parse(response.body!);
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].image.width, 160);
  assert.match(profiles[0].image.url, /^https:\/\/cdn.test\/profiles\/processed\/p_aria\/small.webp\?.*Signature=/);
});

test("stale pointers advance the cursor and never expose deleted or mismatched profiles", async t => {
  const send = directory(t, ["area", "aria", "arla", "arms", "arno"], [
    profile("area"), { ...alias("area"), profileId: "different" },
    alias("aria"), { ...profile("aria"), username: "renamed" },
    alias("arla"), { ...profile("arla"), deletedAt: "yesterday" },
    alias("arms"), alias("arno"), profile("arno")
  ]);
  const first = JSON.parse((await search("ar", undefined, "4")).body!);
  assert.deepEqual(first, { profiles: [], nextCursor: "arms" });
  const next = JSON.parse((await search("ar", first.nextCursor)).body!);
  assert.deepEqual(next.profiles.map((row: Row) => row.username), ["arno"]);
  assert.equal(send.mock.callCount(), 4);
});

test("onboarding reserves the username and publishes its search pointer in one transaction", async t => {
  const { handler: onboard } = await import("./complete-onboarding.js");
  const event = {
    requestContext: { authorizer: { lambda: { firebaseUid: "viewer", email: "a@example.org" } } },
    body: JSON.stringify({ username: " Aria ", displayName: "Aria" })
  } as unknown as APIGatewayProxyEventV2;
  let conflict = false;
  const send = t.mock.method(documentClient, "send", async (command: unknown) => {
    assert.ok(command instanceof TransactWriteCommand);
    const records = command.input.TransactItems!;
    assert.equal(records.length, 5);
    const profileId = records[3].Put?.Item?.profileId;
    assert.ok(profileId);
    assert.equal(records[2].Put?.Item?.PK, "USERNAME#aria");
    assert.equal(records[2].Put?.ConditionExpression, "attribute_not_exists(PK)");
    assert.deepEqual(records[4].Put, {
      TableName: "profiles", Item: { PK: "SEARCH#ar", SK: "USERNAME#aria", profileId }
    });
    if (conflict) throw new TransactionCanceledException({
      $metadata: {}, message: "duplicate",
      CancellationReasons: [{}, {}, { Code: "ConditionalCheckFailed" }, {}, {}]
    });
    return {};
  });
  assert.equal((await onboard(event)).statusCode, 201);
  conflict = true;
  const rejected = await onboard(event);
  assert.equal(rejected.statusCode, 409);
  assert.equal(JSON.parse(rejected.body!).code, "ONBOARDING_CONFLICT");
  assert.equal(send.mock.callCount(), 2);
});
