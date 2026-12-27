import test from "node:test";
import assert from "node:assert/strict";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { ConditionalCheckFailedException, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import {
  BatchGetCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand
} from "@aws-sdk/lib-dynamodb";
import { documentClient } from "../lib/dynamodb.js";

Object.assign(process.env, {
  POSTS_TABLE_NAME: "posts",
  PROFILES_TABLE_NAME: "profiles",
  SUBSCRIPTIONS_TABLE_NAME: "subscriptions"
});

const { handler } = await import("./social.js");
const event = (routeKey: string, body?: unknown, profileId = "reader") => ({
  requestContext: {
    http: { method: routeKey.split(" ")[0] },
    authorizer: { lambda: { firebaseUid: "uid", userId: "viewer", profileId } }
  },
  routeKey,
  pathParameters: { postId: "abc", commentId: "xyz" },
  body: JSON.stringify(body)
}) as unknown as APIGatewayProxyEventV2;

const creator = { PK: "PROFILE#creator", SK: "METADATA", profileId: "creator", username: "writer" };
const post = {
  PK: "POST#abc",
  postId: "abc",
  profileId: "creator",
  status: "READY",
  visibility: "PUBLIC"
};

test("social routes require onboarding and reject injected cursor keys before reads", async () => {
  const request = event("GET /me/saved");
  request.queryStringParameters = { cursor: "USER#other" };
  assert.equal((await handler(request)).statusCode, 400);
  request.requestContext = {} as APIGatewayProxyEventV2["requestContext"];
  assert.equal((await handler(request)).statusCode, 401);
});

test("only accessible published posts accept saves, reports, or comment reads/writes", async t => {
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof BatchGetCommand) {
      assert.ok(command.input.RequestItems?.subscriptions.ConsistentRead);
      return { Responses: { subscriptions: [] } };
    }
    assert.ok(command instanceof GetCommand);
    assert.ok(command.input.ConsistentRead);
    return { Item: { ...post, visibility: "MEMBERS" } };
  });
  for (const route of ["GET /posts/{postId}/comments", "POST /posts/{postId}/comments",
    "PUT /posts/{postId}/saved", "POST /posts/{postId}/reports"]) {
    const response = await handler(event(route, { body: "message", reason: "spam" }));
    assert.equal(response.statusCode, 404);
  }
});

test("bookmarks are self-scoped pointers, removable even when access has expired", async t => {
  const key = { PK: "USER#viewer", SK: "SAVED#abc" };
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      if (command.input.Key?.SK === "METADATA") return { Item: command.input.TableName === "profiles" ? creator : post };
      assert.deepEqual(command.input.Key, key);
      return { Item: key };
    }
    if (command instanceof PutCommand) assert.deepEqual(command.input.Item, { ...key, postId: "abc" });
    else {
      assert.ok(command instanceof DeleteCommand);
      assert.deepEqual(command.input.Key, key);
    }
    return {};
  });
  for (const method of ["PUT", "GET", "DELETE"]) {
    const result = await handler(event(method + " /posts/{postId}/saved"));
    assert.deepEqual(JSON.parse(result.body!), { saved: method !== "DELETE" });
  }
});

test("saved lists use server-bound pagination, suppress stale media, and restore bookmark order", async t => {
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof QueryCommand) {
      assert.equal(command.input.Limit, 24);
      assert.deepEqual(command.input.ExclusiveStartKey, { PK: "USER#viewer", SK: "SAVED#last" });
      return {
        Items: [{ postId: "locked" }, { postId: "abc" }, { postId: "deleted" }],
        LastEvaluatedKey: { PK: "USER#viewer", SK: "SAVED#deleted" }
      };
    }
    assert.ok(command instanceof BatchGetCommand);
    if (command.input.RequestItems?.subscriptions) return { Responses: { subscriptions: [] } };
    if (command.input.RequestItems?.profiles) return {
      Responses: { profiles: [creator] }
    };
    return { Responses: { posts: [
      { ...post, PK: "POST#deleted", postId: "deleted", status: "DELETED", caption: "private" },
      post,
      { ...post, PK: "POST#locked", postId: "locked", visibility: "MEMBERS", media: [{ processedKey: "private" }] }
    ] } };
  });
  const result = await handler({ ...event("GET /me/saved"), queryStringParameters: { cursor: "last" } });
  assert.deepEqual(JSON.parse(result.body!), {
    saved: [{ postId: "locked" }, { postId: "abc", username: "writer" }, { postId: "deleted" }],
    nextCursor: "deleted"
  });
});

test("comments are bounded, server attributed, and transactionally rate limited", async t => {
  let written = false;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: command.input.TableName === "profiles" ? creator : post };
    assert.ok(command instanceof TransactWriteCommand);
    const [counter, record, marker] = command.input.TransactItems!;
    assert.equal(counter.Update?.ExpressionAttributeValues?.[":delta"], 1);
    assert.equal(record.Put?.Item?.profileId, "reader");
    assert.equal(record.Put?.Item?.body, "hello");
    assert.equal(marker.Put?.Item?.PK, "USER#viewer");
    assert.ok(marker.Put?.ConditionExpression);
    if (written) throw new TransactionCanceledException({
      $metadata: {}, message: "rate limited",
      CancellationReasons: [{}, {}, { Code: "ConditionalCheckFailed" }]
    });
    written = true;
    return {};
  });
  const add = (body: string) => handler(event("POST /posts/{postId}/comments", { body, profileId: "forged" }));
  assert.equal((await add(" ")).statusCode, 400);
  assert.equal((await add("a".repeat(501))).statusCode, 400);
  assert.equal((await add("  hello ")).statusCode, 201);
  assert.equal((await add("hello")).statusCode, 429);
});

test("only the comment author or post owner can remove a comment with a matching counter decrement", async t => {
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: command.input.TableName === "profiles" ? creator : post };
    assert.ok(command instanceof TransactWriteCommand);
    const [counter, record] = command.input.TransactItems!;
    assert.equal(counter.Update?.ExpressionAttributeValues?.[":delta"], -1);
    assert.deepEqual(record.Delete?.Key, { PK: "POST#abc", SK: "COMMENT#xyz" });
    if (record.Delete?.ConditionExpression === "attribute_exists(PK)") return {};
    assert.equal(record.Delete?.ConditionExpression, "profileId = :author");
    assert.equal(record.Delete?.ExpressionAttributeValues?.[":author"], "reader");
    throw new TransactionCanceledException({
      $metadata: {}, message: "other author's comment",
      CancellationReasons: [{}, { Code: "ConditionalCheckFailed" }]
    });
  });
  const route = "DELETE /posts/{postId}/comments/{commentId}";
  assert.equal((await handler(event(route))).statusCode, 404);
  assert.equal((await handler(event(route, undefined, "creator"))).statusCode, 200);
});

test("reports accept only known reasons and preserve the first report per user", async t => {
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: command.input.TableName === "profiles" ? creator : post };
    assert.ok(command instanceof PutCommand);
    assert.equal(command.input.Item?.PK, "MODERATION#OPEN");
    assert.equal(command.input.Item?.SK, "POST#abc#USER#viewer");
    assert.equal(command.input.Item?.reason, "spam");
    assert.equal(command.input.ConditionExpression, "attribute_not_exists(PK)");
    throw new ConditionalCheckFailedException({ $metadata: {}, message: "duplicate" });
  });
  const route = "POST /posts/{postId}/reports";
  assert.equal((await handler(event(route, { reason: "unknown" }))).statusCode, 400);
  assert.equal((await handler(event(route, { reason: "spam" }))).statusCode, 202);
});
