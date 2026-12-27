import { strict as assert } from "node:assert";
import { test } from "node:test";
import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { BatchGetCommand, DeleteCommand, GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { documentClient } from "../lib/dynamodb.js";
import { parseFeedQuery } from "../lib/feed-page.js";
import { feedIndexKeys } from "../lib/feed-index.js";
import { handler as feed } from "./get-feed.js";
import { handler } from "./orbits.js";

Object.assign(process.env, {
  USERS_TABLE_NAME: "users", POSTS_TABLE_NAME: "posts", PROFILES_TABLE_NAME: "profiles",
  SUBSCRIPTIONS_TABLE_NAME: "subscriptions", MEDIA_BASE_URL: "https://cdn.example",
  MEDIA_SIGNING_KEY_PAIR_ID: "test", MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME: "local"
});
const fields = { title: "Late hours", theme: "ember", profileIds: ["orbit-miareyes", "p_1"] };
const saved = {
  ...fields, PK: "ORBITS#viewer", SK: "ORBIT#1", orbitId: "1",
  updatedAt: new Date().toISOString(), revision: "762d2ba7-6f3d-4ffd-9bc1-a32937e98e9a"
};
const creator = { PK: "PROFILE#p_1", SK: "METADATA", profileId: "p_1", username: "artist",
  displayName: "Artist", email: "hidden", userId: "u_hidden" };

function request(method: string, body?: unknown, id = "1", query: Record<string, string> = {}) {
  return {
    routeKey: method === "GET" ? "GET /feed" : method + " /me/orbits/{orbitId}",
    requestContext: { http: { method }, authorizer: {
      lambda: { firebaseUid: "uid", userId: "viewer", profileId: "p_self" }
    } },
    pathParameters: { orbitId: id }, queryStringParameters: query, body: JSON.stringify(body)
  } as unknown as APIGatewayProxyEventV2;
}

test("only onboarded accounts can use bounded private orbit slots", async t => {
  const api = t.mock.method(documentClient, "send", () => { throw new Error("Unexpected DB call"); });
  const unauthenticated = request("GET");
  Reflect.deleteProperty(unauthenticated.requestContext, "authorizer");
  assert.equal((await handler(unauthenticated)).statusCode, 401);
  for (const invalid of [
    request("PUT", fields, "9"), request("DELETE"), request("PUT", { ...fields, title: " " }),
    request("PUT", { ...fields, profileIds: ["p_a", "p_a"] }),
    request("PUT", { ...fields, profileIds: Array.from({ length: 9 }, (_, i) => "p_" + i) }),
    request("PUT", { ...fields, userId: "victim" }), request("PUT", { ...fields, profileIds: ["PROFILE#escape"] })
  ]) assert.equal((await handler(invalid)).statusCode, 400);
  assert.equal(api.mock.callCount(), 0);
});

test("create, edit and remove use viewer keys with optimistic version checks", async t => {
  let writes = 0;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof BatchGetCommand) return { Responses: { profiles: [creator] } };
    if (command instanceof PutCommand) {
      assert.equal(command.input.Item?.PK, saved.PK);
      assert.equal(command.input.Item?.SK, saved.SK);
      assert.equal(command.input.ConditionExpression, writes ? "revision = :revision" : "attribute_not_exists(PK)");
      if (writes) assert.equal(command.input.ExpressionAttributeValues?.[":revision"], saved.revision);
    } else {
      assert.ok(command instanceof DeleteCommand);
      assert.equal(command.input.ExpressionAttributeValues?.[":revision"], saved.revision);
      assert.deepEqual(command.input.Key, { PK: saved.PK, SK: saved.SK });
    }
    if (++writes === 4) throw new ConditionalCheckFailedException({ message: "changed", $metadata: {} });
    return {};
  });
  const created = await handler(request("PUT", fields));
  assert.equal(created.statusCode, 200);
  assert.equal(JSON.parse(created.body!).orbit.title, fields.title);
  assert.equal((await handler(request("PUT", { ...fields, revision: saved.revision }))).statusCode, 200);
  const remove = request("DELETE", undefined, "1", { revision: saved.revision });
  assert.equal((await handler(remove)).statusCode, 200);
  assert.equal((await handler(remove)).statusCode, 409);
});

test("shelf hydrates only public fields, without sending profile secrets to a client", async t => {
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof QueryCommand) {
      assert.equal(command.input.ExpressionAttributeValues?.[":viewer"], "ORBITS#viewer");
      assert.equal(command.input.Limit, 8);
      return { Items: [saved] };
    }
    assert.ok(command instanceof BatchGetCommand);
    assert.equal(command.input.RequestItems!.profiles.Keys?.length, 1);
    return { Responses: { profiles: [creator] } };
  });
  const result = await handler(request("GET"));
  assert.equal(result.headers?.["cache-control"], "private, no-store");
  assert.doesNotMatch(result.body!, /hidden|ORBITS#/);
  assert.equal(JSON.parse(result.body!).profiles[0].displayName, "Artist");
});

test("custom feeds isolate account, slot, cursor, audience, and starter IDs", async t => {
  assert.equal(parseFeedQuery({ orbitId: "1" }, false), undefined);
  assert.equal(parseFeedQuery({ orbitId: "1", following: "true" }, true), undefined);
  const metadata = { profileId: "p_1", postId: "post_1", visibility: "FOLLOWERS", createdAt: "2026-01-01T00:00:00.000Z" };
  const post = { ...metadata, ...feedIndexKeys(metadata), PK: "POST#post_1", SK: "METADATA", status: "READY",
    caption: "secret text", media: [{ type: "IMAGE", processedKey: "secret" }] };
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      assert.deepEqual(command.input.Key, { PK: saved.PK, SK: saved.SK });
      return { Item: saved };
    }
    if (command instanceof QueryCommand) {
      assert.equal(command.input.IndexName, "GSI1");
      assert.equal(command.input.ExpressionAttributeValues?.[":partition"], "PROFILE#p_1");
      return { Items: [1, 2].map(i => ({ PK: "POST#post_" + i, GSI1SK: post.GSI2SK })) };
    }
    assert.ok(command instanceof BatchGetCommand);
    return { Responses: { profiles: [creator], subscriptions: [], posts: [post] } };
  });
  const result = await feed(request("GET", undefined, "1", { orbitId: "1", limit: "1" }));
  assert.equal(result.statusCode, 200);
  const data = JSON.parse(result.body!);
  assert.equal(data.posts[0].locked, true);
  assert.doesNotMatch(result.body!, /secret/);
  assert.ok(data.nextCursor);
  assert.ok(parseFeedQuery({ cursor: data.nextCursor, orbitId: "1" }, true));
  assert.equal(parseFeedQuery({ cursor: data.nextCursor, orbitId: "2" }, true), undefined);
  assert.equal(parseFeedQuery({ cursor: data.nextCursor }, true), undefined);
});
