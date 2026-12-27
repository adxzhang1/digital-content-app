import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import {
  BatchGetCommand, GetCommand, QueryCommand, TransactGetCommand, TransactWriteCommand
} from "@aws-sdk/lib-dynamodb";
import { v7 as uuidv7 } from "uuid";
import { activityIdPattern, inboxKey, newActivity, readKey } from "../lib/activity.js";
import { documentClient } from "../lib/dynamodb.js";

Object.assign(process.env, {
  POSTS_TABLE_NAME: "posts", PROFILES_TABLE_NAME: "profiles", SUBSCRIPTIONS_TABLE_NAME: "follows",
  MEDIA_BASE_URL: "https://cdn.test", MEDIA_SIGNING_KEY_PAIR_ID: "test",
  MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME: "test"
});
const { handler } = await import("./activity.js");

const actor = { firebaseUid: "uid", userId: "privateActorId", profileId: "alice" };
const recipient = { firebaseUid: "owner", userId: "creatorId", profileId: "creator" };
const post = { PK: "POST#abc", SK: "METADATA", postId: "abc", profileId: "creator", status: "READY" };
const request = (routeKey = "GET /me/activity", viewer = recipient, body?: unknown) => ({
  routeKey, requestContext: {
    http: { method: routeKey.split(" ")[0] },
    authorizer: { lambda: viewer }
  },
  pathParameters: { profileId: recipient.profileId, postId: "abc", username: "creator" },
  body: JSON.stringify(body)
}) as unknown as APIGatewayProxyEventV2;

function cancelled(index: number) {
  return new TransactionCanceledException({
    $metadata: {}, message: "condition",
    CancellationReasons: Array.from({ length: index + 1 },
      (_, i) => ({ Code: i === index ? "ConditionalCheckFailed" : "None" }))
  });
}

test("cached actors cannot add likes, follows or comments after deactivation", async t => {
  const { handler: follow } = await import("./update-profile-subscription.js");
  const { handler: like } = await import("./like-post.js");
  const { handler: social } = await import("./social.js");
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) return command.input.TableName === "profiles"
      ? { Item: { profileId: recipient.profileId, username: "creator" } }
      : { Item: post };
    if (command instanceof TransactGetCommand) return { Responses: [{ Item: post }, {}] };
    assert.ok(command instanceof TransactWriteCommand);
    const writes = command.input.TransactItems!;
    const guard = writes.at(-1)?.ConditionCheck;
    assert.equal(guard?.TableName, "profiles");
    assert.deepEqual(guard?.Key, { PK: "PROFILE#alice", SK: "METADATA" });
    assert.equal(guard?.ExpressionAttributeValues?.[":ownerUser"], actor.userId);
    assert.equal(guard?.ExpressionAttributeValues?.[":active"], "ACTIVE");
    assert.match(guard!.ConditionExpression!, /attribute_not_exists\(deletedAt\)/);
    throw cancelled(writes.length - 1);
  });
  for (const result of [
    await follow(request("PUT /subscriptions/profile/{profileId}", actor)),
    await like(request("POST", actor)),
    await social(request("POST /posts/{postId}/comments", actor, { body: "test" })),
    await social(request("POST /posts/{postId}/comments", actor, { body: "test", requestId: randomUUID() }))
  ]) {
    assert.equal(result.statusCode, 403);
    assert.equal(JSON.parse(result.body!).code, "PROFILE_INACTIVE");
  }
});

test("an expired member may withdraw only their own comment without reading the thread", async t => {
  const { handler: social } = await import("./social.js");
  let state = "READY";
  let allowed = true;
  const id = uuidv7();
  const event = request("DELETE /posts/{postId}/comments/{commentId}", actor);
  event.pathParameters!.commentId = id;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      assert.equal(command.input.Key?.SK, "METADATA");
      return { Item: { ...post, visibility: "MEMBERS", status: state, caption: "private" } };
    }
    assert.ok(command instanceof TransactWriteCommand);
    const [counter, comment, notification] = command.input.TransactItems!;
    assert.match(counter.Update!.ConditionExpression!, /commentCount >= :one/);
    assert.equal(comment.Delete?.ConditionExpression, "profileId = :author");
    assert.equal(comment.Delete?.ExpressionAttributeValues?.[":author"], actor.profileId);
    assert.deepEqual(notification.Delete?.Key, inboxKey("creator", id));
    if (!allowed) throw cancelled(1);
    return {};
  });
  const success = await social(event);
  assert.equal(success.statusCode, 200);
  assert.deepEqual(JSON.parse(success.body!), { commentId: id });
  allowed = false;
  const forbidden = await social(event);
  assert.equal(forbidden.statusCode, 404);
  state = "HIDDEN";
  assert.deepEqual(await social(event), forbidden);
});

test("recipient, cursor and read target are bound to the onboarded session", async t => {
  const mock = t.mock.method(documentClient, "send", async () => assert.fail("Unexpected request"));
  const noUser = { ...request(), requestContext: {} } as APIGatewayProxyEventV2;
  assert.equal((await handler(noUser)).statusCode, 401);
  const malicious = { ...request(), queryStringParameters: { cursor: "PROFILE#other" } };
  assert.equal((await handler(malicious)).statusCode, 400);
  for (const body of [{ throughId: "invalid" }, { throughId: uuidv7(), profileId: actor.profileId }]) {
    const result = await handler(request("PUT /me/activity/read", recipient, body));
    assert.equal(result.statusCode, 400);
    assert.equal(result.headers?.["cache-control"], "private, no-store");
  }
  assert.equal(mock.mock.callCount(), 0);
});

test("repeated follows are a single transaction and unfollows remove the matching subscription", async t => {
  const { handler: follow } = await import("./update-profile-subscription.js");
  let active: string | undefined;
  let events = 0;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      return command.input.TableName === "profiles"
        ? { Item: { profileId: recipient.profileId, username: "creator" } }
        : { Item: active ? { activityId: active } : undefined };
    }
    assert.ok(command instanceof TransactWriteCommand);
    const [marker, notification] = command.input.TransactItems!;
    if (marker.Delete) {
      assert.deepEqual(marker.Delete.Key, { PK: "USER#privateActorId", SK: "SUBSCRIPTION#creator" });
      assert.equal(marker.Delete.ExpressionAttributeValues?.[":id"], active);
      assert.deepEqual(notification.Delete?.Key, inboxKey("creator", active!));
      active = undefined;
      return {};
    }
    const { Update } = marker, { Put } = notification;
    assert.equal(Update?.TableName, "follows");
    assert.match(Update!.ConditionExpression!, /#status <> :active/);
    if (active) throw cancelled(0);
    const item = Put!.Item!;
    assert.equal(Put?.TableName, "posts");
    assert.equal(Update?.ExpressionAttributeValues?.[":id"], item.id);
    assert.equal(item.kind, "FOLLOW");
    assert.match(item.id, activityIdPattern);
    assert.equal(item.PK, "PROFILE#creator");
    assert.equal(item.SK, "ACTIVITY#" + item.id);
    assert.equal(item.expiresAt, Math.floor(Date.parse(item.createdAt) / 1000) + 60 * 86400);
    events++;
    active = item.id;
    return {};
  });
  for (const method of ["PUT", "PUT", "DELETE", "DELETE"]) {
    const result = await follow(request(method + " /subscriptions/profile/{profileId}", actor));
    assert.equal(result.statusCode, 200);
  }
  assert.equal(events, 1);
  assert.equal(active, undefined);
  assert.equal((await follow(request("PUT /subscriptions/profile/{profileId}"))).statusCode, 400);
});

test("hearts share the marker transaction, remove the exact event and suppress self reactions", async t => {
  const { handler: like } = await import("./like-post.js");
  let reaction: Record<string, unknown> | undefined;
  let changes = 0;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: { profileId: recipient.profileId, username: "creator" } };
    if (command instanceof TransactGetCommand) return { Responses: [{ Item: post }, { Item: reaction }] };
    assert.ok(command instanceof TransactWriteCommand);
    const [, marker, event] = command.input.TransactItems!;
    if (marker.Put) {
      reaction = marker.Put.Item;
      if (reaction?.SK === "LIKE#creatorId") {
        assert.equal(event.Put, undefined);
        assert.equal(event.ConditionCheck?.Key?.PK, "PROFILE#creator");
      }
      else {
        assert.equal(event.Put?.Item?.kind, "LIKE");
        assert.equal(event.Put?.Item?.id, reaction?.activityId);
        assert.equal(event.Put?.Item?.postId, post.postId);
      }
    } else {
      assert.deepEqual(event.Delete?.Key, inboxKey("creator", String(reaction?.activityId)));
      assert.equal(marker.Delete?.ExpressionAttributeValues?.[":id"], reaction?.activityId);
      reaction = undefined;
    }
    changes++;
    return {};
  });
  for (const method of ["POST", "POST", "DELETE", "DELETE"]) await like(request(method, actor));
  await like(request("POST", recipient));
  assert.equal(changes, 3);
});

test("a comment retry reuses its ID without another event, including after a lost response", async t => {
  const { handler: social } = await import("./social.js");
  const body = { body: "Private comment", requestId: randomUUID() };
  let id: string | undefined;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      const key = command.input.Key!;
      if (command.input.TableName === "profiles") return { Item: { profileId: recipient.profileId } };
      if (key.SK === "METADATA") return { Item: post };
      if (key.SK === "COMMENT#" + id) return { Item: { body: body.body } };
      assert.deepEqual(key, { PK: "USER#privateActorId", SK: "COMMENT_REQUEST#" + body.requestId });
      return { Item: { postId: post.postId, commentId: id } };
    }
    assert.ok(command instanceof TransactWriteCommand);
    const [, action, rate, dedup, notification] = command.input.TransactItems!;
    if (action.Delete) {
      assert.deepEqual(rate.Delete?.Key, inboxKey("creator", id!));
      return {};
    }
    assert.equal(dedup.Put?.ConditionExpression, "attribute_not_exists(PK)");
    if (id) throw cancelled(3);
    id = action.Put?.Item?.commentId;
    assert.equal(notification.Put?.Item?.id, id);
    assert.equal(notification.Put?.Item?.kind, "COMMENT");
    assert.doesNotMatch(JSON.stringify([notification, dedup]), /Private comment/);
    return {};
  });
  const create = (payload: typeof body) => social(request("POST /posts/{postId}/comments", actor, payload));
  assert.equal((await create(body)).statusCode, 201);
  assert.deepEqual(JSON.parse((await create(body)).body!), { commentId: id });
  assert.equal((await create({ ...body, body: "Different" })).statusCode, 409);
  const del = request("DELETE /posts/{postId}/comments/{commentId}", actor);
  del.pathParameters!.commentId = id;
  assert.equal((await social(del)).statusCode, 200);
});

test("inbox verifies live actions, skips stale pointers, retries projected reads and preserves cursor order", async t => {
  const row = (kind: "LIKE" | "FOLLOW" | "COMMENT") => {
    const action = kind === "COMMENT" ? { kind, postId: "abc", commentId: uuidv7() }
      : kind === "LIKE" ? { kind, postId: "abc" } : { kind };
    return newActivity(actor, "creator", action).writes[0].Put.Item;
  };
  const oldFollow = row("FOLLOW");
  const currentFollow = row("FOLLOW");
  const like = row("LIKE");
  const comment = row("COMMENT");
  const cursor = uuidv7();
  let profileReads = 0;
  let removed = false;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof QueryCommand) {
      assert.equal(command.input.Limit, 24);
      assert.equal(command.input.ScanIndexForward, false);
      assert.deepEqual(command.input.ExclusiveStartKey, inboxKey("creator", cursor));
      return {
        Items: [
          { ...like, expiresAt: 1 }, { ...like, actorProfileId: "creator" },
          { ...comment, PK: "PROFILE#other" }, comment, like, currentFollow, oldFollow
        ],
        LastEvaluatedKey: inboxKey("creator", oldFollow.id)
      };
    }
    assert.ok(command instanceof BatchGetCommand);
    const [table, batch] = Object.entries(command.input.RequestItems!)[0];
    assert.ok(batch.ConsistentRead);
    assert.ok(batch.ProjectionExpression);
    assert.doesNotMatch(JSON.stringify(batch.ExpressionAttributeNames), /caption|media|body/);
    assert.equal(new Set(batch.Keys!.map(key => JSON.stringify(key))).size, batch.Keys!.length);
    if (table === "profiles") {
      assert.equal(batch.Keys!.length, 1);
      if (!profileReads++) return { UnprocessedKeys: { profiles: batch } };
      return { Responses: { profiles: [{
        PK: "PROFILE#alice", SK: "METADATA", profileId: "alice", username: "alice", displayName: "Alice",
        userId: actor.userId, bio: "Sensitive"
      }] } };
    }
    if (table === "follows") return { Responses: { follows: removed ? [] : [{
      PK: "USER#privateActorId", SK: "SUBSCRIPTION#creator", status: "ACTIVE", activityId: currentFollow.id
    }] } };
    return { Responses: { posts: [
      { ...post, status: removed ? "HIDDEN" : "READY", caption: "Sensitive" },
      { PK: post.PK, SK: "LIKE#privateActorId", activityId: like.id },
      { PK: post.PK, SK: "COMMENT#" + comment.id, commentId: comment.id, profileId: "alice", body: "Sensitive" },
      { ...readKey("creator"), throughId: like.id }
    ] } };
  });
  const input = { ...request(), queryStringParameters: { cursor } };
  const result = await handler(input);
  assert.equal(result.headers?.["cache-control"], "private, no-store");
  assert.doesNotMatch(result.body!, /Sensitive|privateActorId|actorUserId|PROFILE#/);
  const data = JSON.parse(result.body!);
  assert.equal(data.nextCursor, oldFollow.id);
  assert.deepEqual(data.events.map((item: { id: string; read: boolean }) => [item.id, item.read]), [
    [comment.id, false], [like.id, true], [currentFollow.id, true]
  ]);
  assert.deepEqual(data.events[0].actor, { profileId: "alice", username: "alice", displayName: "Alice" });
  assert.equal(data.events[2].postId, undefined);
  assert.equal(profileReads, 2);
  removed = true;
  assert.deepEqual(JSON.parse((await handler(input)).body!), { events: [], nextCursor: oldFollow.id });
});

test("read markers only advance through unexpired events belonging to the recipient", async t => {
  const older = uuidv7(), newer = uuidv7(), foreign = uuidv7();
  let watermark: string | undefined;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: { throughId: watermark } };
    assert.ok(command instanceof TransactWriteCommand);
    const [{ ConditionCheck }, { Update }] = command.input.TransactItems!;
    const id = Update!.ExpressionAttributeValues![":id"];
    assert.deepEqual(ConditionCheck?.Key, inboxKey("creator", id));
    assert.match(ConditionCheck!.ConditionExpression!, /expiresAt > :now/);
    assert.deepEqual(Update?.Key, readKey("creator"));
    assert.match(Update!.ConditionExpression!, /throughId < :id/);
    if (id === foreign) throw cancelled(0);
    if (watermark && id <= watermark) throw cancelled(1);
    watermark = id;
    return {};
  });
  const write = (throughId: string) => handler(request("PUT /me/activity/read", recipient, { throughId }));
  for (const id of [newer, older, newer]) {
    assert.deepEqual(JSON.parse((await write(id)).body!), { throughId: newer });
  }
  assert.equal((await write(foreign)).statusCode, 404);
});
