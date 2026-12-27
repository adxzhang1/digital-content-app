import assert from "node:assert/strict";
import test from "node:test";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import {
  BatchGetCommand,
  GetCommand,
  QueryCommand,
  TransactGetCommand,
  UpdateCommand
} from "@aws-sdk/lib-dynamodb";
import { documentClient } from "../lib/dynamodb.js";
import { membershipKey } from "../lib/entitlements.js";
import { batchPostAccess, canViewPost } from "../lib/post-access.js";

Object.assign(process.env, {
  POSTS_TABLE_NAME: "posts", PROFILES_TABLE_NAME: "profiles",
  SUBSCRIPTIONS_TABLE_NAME: "subscriptions", STRIPE_MODE: "test",
  MEDIA_BASE_URL: "https://cdn.test", MEDIA_SIGNING_KEY_PAIR_ID: "test",
  MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME: "test"
});

const viewer = { firebaseUid: "uid", profileId: "own", userId: "viewer" };
const owner = { ...viewer, profileId: "creator" };
const post = {
  profileId: "creator", postId: "abc", status: "READY",
  visibility: "MEMBERS", caption: "Private caption", likeCount: 99,
  createdAt: "2026-04-11T20:30:12.123Z",
  media: [{ mediaId: "sensitive", processedKey: "secret.jpg" }]
};

function request(routeKey: string, user = viewer) {
  return {
    routeKey,
    pathParameters: { username: "creator", postId: post.postId },
    requestContext: { http: { method: routeKey.split(" ")[0] }, authorizer: { lambda: user } }
  } as unknown as APIGatewayProxyEventV2;
}

test("authorization deduplicates one page, separates follows from payments and rejects stale or malformed grants", async t => {
  const entries = [
    { ...post, visibility: "PUBLIC" },
    { ...post, visibility: undefined },
    { ...post, visibility: "FOLLOWERS" },
    post, post,
    { ...post, visibility: "UNKNOWN" }
  ];
  assert.deepEqual(await batchPostAccess(undefined, entries), [true, false, false, false, false, false]);
  assert.deepEqual(await batchPostAccess(owner, entries), entries.map(() => true));

  let grants: Record<string, unknown>[] = [{ PK: "USER#viewer", SK: "SUBSCRIPTION#creator", status: "ACTIVE" }];
  let reads = 0;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    assert.ok(command instanceof BatchGetCommand);
    const batch = command.input.RequestItems!.subscriptions;
    assert.equal(batch.ConsistentRead, true);
    assert.ok(batch.Keys!.length <= 2);
    reads++;
    return { Responses: { subscriptions: grants } };
  });
  assert.deepEqual(await batchPostAccess(viewer, entries), [true, true, true, false, false, false]);
  assert.equal(reads, 1);
  const paid = {
    ...membershipKey(viewer.userId, post.profileId),
    provider: "stripe", status: "active", paymentVerified: true, mode: "test",
    subscriptionId: "sub_valid", currentPeriodEnd: Math.floor(Date.now() / 1000) + 300
  };
  grants = [paid];
  assert.deepEqual(await batchPostAccess(viewer, entries), [true, true, true, true, true, false]);
  for (const change of [{ status: "inactive" }, { paymentVerified: false }, { currentPeriodEnd: 0 },
    { mode: "live" }, { PK: "USER#other" }, { SK: "MEMBERSHIP#test#other" }]) {
    grants = [{ ...paid, ...change }];
    assert.equal(await canViewPost(viewer, post), false);
  }
});

test("public list, refresh, direct links and signed-in hearts do not leak or sign restricted media", async t => {
  const { handler: list } = await import("./get-profile-posts.js");
  const { handler: detail } = await import("./get-post-detail.js");
  const { handler: like } = await import("./like-post.js");
  const cursor = `POST#${post.createdAt}#abc`;
  const visible = { ...post, postId: "visible", visibility: "PUBLIC", media: [] };
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      return { Item: command.input.TableName === "profiles" ? { profileId: "creator", username: "creator" } : post };
    }
    if (command instanceof QueryCommand) {
      assert.equal(command.input.Limit, 36);
      return { Items: [post, visible], LastEvaluatedKey: { GSI1SK: cursor } };
    }
    if (command instanceof BatchGetCommand) {
      return { Responses: { posts: [visible, post], subscriptions: [] } };
    }
    assert.ok(command instanceof TransactGetCommand, "no reaction should be written");
    return { Responses: [{ Item: post }, {}] };
  });
  const guest = request("GET /public/profiles/{username}/posts", owner);
  const result = await list(guest);
  const page = JSON.parse(result.body!);
  assert.equal(page.nextCursor, cursor);
  assert.deepEqual(page.posts.map((entry: { locked: boolean }) => entry.locked), [true, false]);
  assert.equal(page.posts[0].caption, "");
  assert.equal(page.posts[0].thumbnail, null);
  assert.equal(page.posts[1].caption, visible.caption);
  const refresh = await list({ ...guest, queryStringParameters: { thumbnailIds: "abc" } });
  assert.deepEqual(JSON.parse(refresh.body!), { thumbnails: [] });
  assert.equal((await list({ ...guest, queryStringParameters: { cursor: "arbitrary" } })).statusCode, 400);
  for (const denied of [
    await detail(request("GET /public/profiles/{username}/posts/{postId}", owner)),
    await detail(request("GET /profiles/{username}/posts/{postId}")),
    await like(request("POST /profiles/{username}/posts/{postId}/like"))
  ]) {
    assert.equal(denied.statusCode, 403);
    assert.equal(JSON.parse(denied.body!).code, "POST_LOCKED");
    assert.doesNotMatch(denied.body!, /Private caption|secret|sensitive/);
  }
});

test("only the owning profile can edit a caption and the database write rechecks ownership and publication", async t => {
  const { handler } = await import("./update-post.js");
  let writes = 0;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: { profileId: "creator", username: "creator" } };
    assert.ok(command instanceof UpdateCommand);
    assert.equal(command.input.Key?.PK, "POST#abc");
    assert.match(command.input.ConditionExpression!, /profileId = :owner AND #status = :ready/);
    assert.equal(command.input.ExpressionAttributeValues?.[":owner"], owner.profileId);
    writes++;
    return {};
  });
  const event = { ...request("PATCH /profiles/{username}/posts/{postId}", owner), body: '{"caption":" Changed "}' };
  assert.equal((await handler({ ...request(event.routeKey), body: event.body })).statusCode, 403);
  assert.equal((await handler({ ...event, body: '{"visibility":"PUBLIC","caption":"Change"}' })).statusCode, 400);
  assert.equal(JSON.parse((await handler(event)).body!).post.caption, "Changed");
  assert.equal(writes, 1);
});
