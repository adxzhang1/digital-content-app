import test from "node:test";
import assert from "node:assert/strict";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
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
const event = (routeKey: string, body?: unknown, profileId = "reader", userId = "viewer") => ({
  requestContext: {
    http: { method: routeKey.split(" ")[0] },
    authorizer: { lambda: { firebaseUid: "uid", userId, profileId } }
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

test("a locked post without a preview rejects saves, reports and comment reads/writes", async t => {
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
    "PUT /posts/{postId}/saved", "POST /posts/{postId}/reports",
    "POST /posts/{postId}/comments/{commentId}/reports"]) {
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
        Items: [{ postId: "locked" }, { postId: "abc" }, { postId: "legacy" }, { postId: "deleted" }],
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
      { ...post, PK: "POST#legacy", postId: "legacy", visibility: undefined },
      post,
      { ...post, PK: "POST#locked", postId: "locked", visibility: "MEMBERS", media: [{ processedKey: "private" }] }
    ] } };
  });
  const result = await handler({ ...event("GET /me/saved"), queryStringParameters: { cursor: "last" } });
  assert.deepEqual(JSON.parse(result.body!), {
    saved: [
      { postId: "locked" },
      { postId: "abc", username: "writer", visibility: "PUBLIC" },
      { postId: "legacy", username: "writer", visibility: "SIGNED_IN" },
      { postId: "deleted" }
    ],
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
    assert.ok(command instanceof TransactWriteCommand);
    const [target, , report] = command.input.TransactItems!;
    assert.doesNotMatch(target.ConditionCheck!.ConditionExpression!, /publicPreview/);
    assert.equal(report.Put?.Item?.PK, "MODERATION#OPEN");
    assert.equal(report.Put?.Item?.SK, "POST#abc#USER#viewer");
    assert.equal(report.Put?.Item?.reason, "spam");
    assert.equal(report.Put?.Item?.target, "post");
    assert.equal(report.Put?.ConditionExpression, "attribute_not_exists(PK)");
    throw new TransactionCanceledException({
      $metadata: {}, message: "duplicate", CancellationReasons: [{}, {}, { Code: "ConditionalCheckFailed" }]
    });
  });
  const route = "POST /posts/{postId}/reports";
  assert.equal((await handler(event(route, { reason: "unknown" }))).statusCode, 400);
  for (const target of ["comment", "POST", "", null, { kind: "preview" }]) {
    assert.equal((await handler(event(route, { reason: "spam", target }))).statusCode, 400);
  }
  assert.equal((await handler(event(route, { reason: "spam", target: "preview" }))).statusCode, 404);
  assert.equal((await handler(event(route, { reason: "spam" }))).statusCode, 202);
  assert.equal((await handler(event(route, { reason: "spam", target: "post" }))).statusCode, 202);
});

test("a creator's own post and preview report attempts match an unavailable post and never write", async t => {
  let item: Record<string, unknown> | undefined;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    assert.ok(command instanceof GetCommand);
    assert.deepEqual(command.input.Key, { PK: "POST#abc", SK: "METADATA" });
    return { Item: item };
  });
  const report = (target?: string) => handler(event("POST /posts/{postId}/reports", {
    reason: "spam", target, profileId: "reader", reporterId: "forged"
  }, "creator", "owner"));
  const unavailable = await report();
  assert.equal(unavailable.statusCode, 404);
  item = post;
  assert.deepEqual(await report(), unavailable);
  assert.deepEqual(await report("post"), unavailable);
  for (const visibility of ["FOLLOWERS", "MEMBERS"]) {
    item = { ...post, visibility, publicPreview: "Published line" };
    for (const target of [undefined, "post", "preview"]) {
      assert.deepEqual(await report(target), unavailable);
    }
  }
});

test("post targets require real access even with a preview, and legacy clients default to the preview", async t => {
  const route = "POST /posts/{postId}/reports";
  let follows = false;
  let checks = 0;
  const targets: unknown[] = [];
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      assert.doesNotMatch(command.input.ProjectionExpression!, /caption|media/);
      return { Item: { ...post, visibility: "FOLLOWERS", publicPreview: "Public line" } };
    }
    if (command instanceof BatchGetCommand) {
      checks++;
      const follow = { PK: "USER#viewer", SK: "SUBSCRIPTION#creator", status: "ACTIVE" };
      assert.ok(command.input.RequestItems?.subscriptions.ConsistentRead);
      return { Responses: { subscriptions: follows ? [follow] : [] } };
    }
    assert.ok(command instanceof TransactWriteCommand);
    const [record, creatorCheck, report] = command.input.TransactItems!;
    assert.equal(record.ConditionCheck?.ExpressionAttributeValues?.[":audience"], "FOLLOWERS");
    assert.equal(creatorCheck.ConditionCheck?.ExpressionAttributeValues?.[":active"], "ACTIVE");
    assert.equal(report.Put?.Item?.SK, "POST#abc#USER#viewer");
    assert.equal(report.Put?.Item?.reporterId, "viewer");
    assert.equal(report.Put?.Item?.profileId, "creator");
    assert.equal(report.Put?.ConditionExpression, "attribute_not_exists(PK)");
    assert.doesNotMatch(JSON.stringify(report.Put), /forged|Public line|viewerId|commentId/);
    targets.push(report.Put?.Item?.target);
    return {};
  });
  const send = (target?: string) => handler(event(route, {
    reason: "rights", target, reporterId: "forged", viewerId: "forged", profileId: "creator",
    viewer: { profileId: "creator" }, visibility: "PUBLIC", locked: false, caption: "forged"
  }));
  assert.equal((await send("post")).statusCode, 404);
  assert.equal(targets.length, 0);
  assert.equal((await send("preview")).statusCode, 202);
  follows = true;
  assert.equal((await send("post")).statusCode, 202);
  assert.equal((await send()).statusCode, 202);
  assert.equal(checks, 2);
  assert.deepEqual(targets, ["preview", "post", "preview"]);
});

test("retries and preview-to-post reports never reveal earlier reports or decisions", async t => {
  const open = new Map<string, unknown>();
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      assert.deepEqual(command.input.Key, { PK: "POST#abc", SK: "METADATA" });
      return { Item: { ...post, visibility: "FOLLOWERS", publicPreview: "A public line" } };
    }
    if (command instanceof BatchGetCommand) {
      return { Responses: { subscriptions: [{ PK: "USER#viewer", SK: "SUBSCRIPTION#creator", status: "ACTIVE" }] } };
    }
    assert.ok(command instanceof TransactWriteCommand);
    const put = command.input.TransactItems![2].Put!;
    assert.equal(put.ConditionExpression, "attribute_not_exists(PK)");
    const { SK, target, reason } = put.Item!;
    if (open.has(SK)) {
      throw new TransactionCanceledException({
        $metadata: {}, message: "duplicate", CancellationReasons: [{}, {}, { Code: "ConditionalCheckFailed" }]
      });
    }
    open.set(SK, { target, reason });
    return {};
  });
  const send = (target: string, reason: string, userId = "viewer") =>
    handler(event("POST /posts/{postId}/reports", { target, reason }, "reader", userId));

  const receipt = await send("preview", "spam");
  assert.equal(receipt.statusCode, 202);
  assert.deepEqual(JSON.parse(receipt.body!), { received: true });
  assert.deepEqual(await send("preview", "spam"), receipt);
  assert.deepEqual(await send("post", "rights"), receipt);
  assert.deepEqual(await send("preview", "unsafe", "another"), receipt);
  assert.deepEqual(open.get("POST#abc#USER#viewer"), { target: "preview", reason: "spam" });
  assert.deepEqual(open.get("POST#abc#USER#another"), { target: "preview", reason: "unsafe" });
  // A dismissal removes the first open item. Neither the reply nor its
  // headers may tell the reporter whether a review has already happened.
  open.delete("POST#abc#USER#viewer");
  assert.deepEqual(await send("post", "rights"), receipt);
  assert.deepEqual(open.get("POST#abc#USER#viewer"), { target: "post", reason: "rights" });
});

test("a locked preview authorizes only a preview report and never an activity event", async t => {
  const route = "POST /posts/{postId}/reports";
  let current = { ...post, visibility: "FOLLOWERS", publicPreview: "Visible headline" };
  let writes = 0;
  let failure = -1;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof BatchGetCommand) return { Responses: { subscriptions: [] } };
    if (command instanceof GetCommand) {
      assert.deepEqual(command.input.Key, { PK: "POST#abc", SK: "METADATA" });
      if (command.input.ProjectionExpression) {
        assert.match(command.input.ProjectionExpression, /publicPreview/);
        assert.doesNotMatch(command.input.ProjectionExpression, /caption|media/);
      }
      return { Item: current };
    }
    assert.ok(command instanceof TransactWriteCommand);
    const actions = command.input.TransactItems!;
    assert.equal(actions.length, 3);
    const [target, owner, report] = actions;
    assert.deepEqual(target.ConditionCheck?.Key, { PK: "POST#abc", SK: "METADATA" });
    assert.match(target.ConditionCheck!.ConditionExpression!, /#visibility = :audience AND publicPreview = :preview/);
    assert.equal(target.ConditionCheck?.ExpressionAttributeValues?.[":ready"], "READY");
    assert.equal(target.ConditionCheck?.ExpressionAttributeValues?.[":audience"], current.visibility);
    assert.equal(target.ConditionCheck?.ExpressionAttributeValues?.[":preview"], "Visible headline");
    assert.equal(owner.ConditionCheck?.TableName, "profiles");
    assert.deepEqual(owner.ConditionCheck?.Key, { PK: "PROFILE#creator", SK: "METADATA" });
    assert.match(owner.ConditionCheck!.ConditionExpression!, /attribute_not_exists\(deletedAt\)/);
    assert.equal(owner.ConditionCheck?.ExpressionAttributeValues?.[":active"], "ACTIVE");
    assert.equal(report.Put?.Item?.SK, "POST#abc#USER#viewer");
    assert.equal(report.Put?.Item?.reason, "unsafe");
    assert.equal(report.Put?.Item?.target, "preview");
    assert.equal(report.Put?.ConditionExpression, "attribute_not_exists(PK)");
    assert.doesNotMatch(JSON.stringify(report.Put), /headline|forged|commentId/);
    writes++;
    if (failure >= 0) throw new TransactionCanceledException({
      $metadata: {}, message: "conditional failure",
      CancellationReasons: [0, 1, 2].map(i => ({ Code: i === failure ? "ConditionalCheckFailed" : "None" }))
    });
    return {};
  });
  const report = () => handler(event(route, {
    reason: "unsafe", reporterId: "forged", commentId: "forged", publicPreview: "forged"
  }));
  for (const visibility of ["FOLLOWERS", "MEMBERS"]) {
    current.visibility = visibility;
    assert.equal((await handler(event(route, { reason: "unsafe", target: "post" }))).statusCode, 404);
    const accepted = await report();
    assert.equal(accepted.statusCode, 202);
    assert.deepEqual(JSON.parse(accepted.body!), { received: true });
    for (const other of ["GET /posts/{postId}/comments", "POST /posts/{postId}/comments",
      "PUT /posts/{postId}/saved", "POST /posts/{postId}/comments/{commentId}/reports"]) {
      assert.equal((await handler(event(other, { reason: "unsafe", body: "message" }))).statusCode, 404);
    }
  }
  failure = 2;
  assert.equal((await report()).statusCode, 202);
  for (failure of [0, 1]) assert.equal((await report()).statusCode, 404);
  assert.equal(writes, 5);
  const valid = current;
  for (const fields of [{ status: "HIDDEN" }, { status: "DELETED" }, { publicPreview: " " },
    { publicPreview: "x".repeat(101) }, { publicPreview: "line\nbreak" }, { visibility: "UNKNOWN" }]) {
    current = { ...valid, ...fields };
    assert.equal((await report()).statusCode, 404);
  }
  assert.equal(writes, 5);
});

test("comment reports bind the viewer and current target, with independent idempotent acknowledgements", async t => {
  const route = "POST /posts/{postId}/comments/{commentId}/reports";
  let comment: { commentId: string; profileId: string } | undefined = { commentId: "xyz", profileId: "author" };
  let failure = -1;
  let authorActive = true;
  let writes = 0;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      assert.equal(command.input.ConsistentRead, true);
      if (command.input.TableName === "profiles") {
        return command.input.Key?.PK === "PROFILE#creator" ? { Item: creator }
          : { Item: { profileId: "author", status: authorActive ? "ACTIVE" : "INACTIVE" } };
      }
      if (command.input.Key?.SK === "METADATA") return { Item: post };
      assert.deepEqual(command.input.Key, { PK: "POST#abc", SK: "COMMENT#xyz" });
      assert.equal(command.input.ProjectionExpression, "commentId, profileId");
      return { Item: comment };
    }
    assert.ok(command instanceof TransactWriteCommand);
    const [parent, target, report] = command.input.TransactItems!;
    assert.deepEqual(parent.ConditionCheck?.Key, { PK: "POST#abc", SK: "METADATA" });
    assert.equal(parent.ConditionCheck?.ExpressionAttributeValues?.[":ready"], "READY");
    assert.deepEqual(target.ConditionCheck?.Key, { PK: "POST#abc", SK: "COMMENT#xyz" });
    assert.equal(target.ConditionCheck?.ExpressionAttributeValues?.[":author"], "author");
    assert.equal(report.Put?.Item?.PK, "MODERATION#OPEN");
    assert.equal(report.Put?.Item?.SK, "POST#abc#COMMENT#xyz#USER#viewer");
    assert.equal(report.Put?.Item?.commentId, "xyz");
    assert.equal(report.Put?.Item?.target, "comment");
    assert.equal(report.Put?.Item?.reason, "harassment");
    assert.equal(report.Put?.ConditionExpression, "attribute_not_exists(PK)");
    assert.doesNotMatch(JSON.stringify(report.Put), /forged|author|private text/);
    writes++;
    if (failure >= 0) throw new TransactionCanceledException({
      $metadata: {}, message: "conditional failure",
      CancellationReasons: [0, 1, 2].map(i => ({ Code: i === failure ? "ConditionalCheckFailed" : "None" }))
    });
    return {};
  });
  const report = (profileId = "reader") => handler(event(route, {
    reason: "harassment", target: "post", commentId: "forged", reporterId: "forged", body: "private text"
  }, profileId));
  assert.equal((await handler(event(route, { reason: "nope" }))).statusCode, 400);
  const invalid = event(route, { reason: "spam" });
  invalid.pathParameters!.commentId = "wrong#key";
  assert.equal((await handler(invalid)).statusCode, 400);
  const first = await report();
  assert.equal(first.statusCode, 202);
  assert.deepEqual(JSON.parse(first.body!), { received: true });
  // A report targets the reply's author independently of post ownership.
  assert.deepEqual(await report("creator"), first);
  assert.equal((await report("author")).statusCode, 404);
  failure = 2;
  assert.deepEqual(await report(), first);
  for (failure of [0, 1]) assert.equal((await report()).statusCode, 404);
  authorActive = false;
  assert.equal((await report()).statusCode, 404);
  comment = { commentId: "xyz", profileId: "reader" };
  assert.equal((await report()).statusCode, 404);
  comment = undefined;
  assert.equal((await report()).statusCode, 404);
  assert.equal(writes, 5);
});
