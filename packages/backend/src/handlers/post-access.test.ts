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
import { membershipKey, membershipPlan } from "../lib/entitlements.js";
import { batchPostAccess, canViewPost } from "../lib/post-access.js";

Object.assign(process.env, {
  POSTS_TABLE_NAME: "posts", PROFILES_TABLE_NAME: "profiles",
  SUBSCRIPTIONS_TABLE_NAME: "subscriptions", STRIPE_MODE: "test",
  MEDIA_BASE_URL: "https://cdn.test", MEDIA_SIGNING_KEY_PAIR_ID: "test",
  MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME: "test"
});

const viewer = { firebaseUid: "uid", profileId: "own", userId: "viewer" };
const owner = { ...viewer, profileId: "creator" };
test("the public plan gives a price or an explicit off state without any seller or viewer data", () => {
  const previous = process.env.STRIPE_MODE;
  try {
    delete process.env.STRIPE_MODE;
    assert.equal(membershipPlan("MEMBERS"), null);
    process.env.STRIPE_MODE = "live";
    assert.deepEqual(membershipPlan("MEMBERS"), { amountCents: 500, currency: "usd", mode: "live" });
    for (const visibility of ["FOLLOWERS", "PUBLIC", "SIGNED_IN", undefined]) {
      assert.equal(membershipPlan(visibility), undefined);
    }
  } finally {
    if (previous) process.env.STRIPE_MODE = previous;
    else delete process.env.STRIPE_MODE;
  }
});

const post = {
  profileId: "creator", postId: "abc", status: "READY",
  visibility: "MEMBERS", caption: "Private caption", publicPreview: "New prints", likeCount: 99,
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
  assert.equal(page.posts[0].publicPreview, post.publicPreview);
  assert.deepEqual(page.posts[0].membershipPlan, { amountCents: 500, currency: "usd", mode: "test" });
  assert.equal("membershipPlan" in page.posts[1], false);
  assert.equal(page.posts[0].thumbnail, null);
  assert.equal(page.posts[1].caption, visible.caption);
  assert.equal("publicPreview" in page.posts[1], false);
  const refresh = await list({ ...guest, queryStringParameters: { thumbnailIds: "abc" } });
  assert.deepEqual(JSON.parse(refresh.body!), { thumbnails: [] });
  assert.equal((await list({ ...guest, queryStringParameters: { cursor: "arbitrary" } })).statusCode, 400);
  for (const denied of [
    await detail(request("GET /public/profiles/{username}/posts/{postId}", owner)),
    await detail(request("GET /profiles/{username}/posts/{postId}"))
  ]) {
    assert.equal(denied.statusCode, 403);
    const body = JSON.parse(denied.body!);
    assert.deepEqual(Object.keys(body).sort(),
      ["code", "membershipPlan", "message", "profileId", "publicPreview", "visibility"]);
    assert.equal(body.code, "POST_LOCKED");
    assert.deepEqual(body.membershipPlan, page.posts[0].membershipPlan);
    assert.equal(body.publicPreview, post.publicPreview);
    assert.doesNotMatch(denied.body!, /Private caption|secret|sensitive/);
  }
  const denied = await like(request("POST /profiles/{username}/posts/{postId}/like"));
  assert.equal(denied.statusCode, 403);
  assert.equal(JSON.parse(denied.body!).code, "POST_LOCKED");
  assert.doesNotMatch(denied.body!, /Private caption|secret|sensitive/);
});

test("owner detail keeps both fields and locked detail never guesses a preview", async t => {
  const { handler } = await import("./get-post-detail.js");
  let stored: Record<string, unknown> = { ...post, media: [] };
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      return { Item: command.input.TableName === "profiles" ? { profileId: "creator", username: "creator" } : stored };
    }
    assert.ok(command instanceof TransactGetCommand);
    return { Responses: [{ Item: stored }, {}] };
  });
  const detail = JSON.parse((await handler(request("GET /profiles/{username}/posts/{postId}", owner))).body!);
  assert.equal(detail.post.caption, post.caption);
  assert.equal(detail.post.publicPreview, post.publicPreview);
  for (const change of [
    { publicPreview: undefined }, { publicPreview: "" }, { publicPreview: "x".repeat(101) },
    { publicPreview: { caption: post.caption } }, { publicPreview: "a\nb" },
    { visibility: undefined }, { visibility: "SIGNED_IN" }, { visibility: "UNKNOWN" }
  ]) {
    stored = { ...post, ...change };
    const result = await handler(request("GET /public/profiles/{username}/posts/{postId}"));
    assert.equal(result.statusCode, 403);
    assert.doesNotMatch(result.body!, /publicPreview|Private caption|sensitive|secret/);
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
    assert.doesNotMatch(command.input.UpdateExpression!, /publicPreview/);
    writes++;
    return { Attributes: { ...post, caption: "Changed" } };
  });
  const event = { ...request("PATCH /profiles/{username}/posts/{postId}", owner), body: '{"caption":" Changed "}' };
  assert.equal((await handler({ ...request(event.routeKey), body: event.body })).statusCode, 403);
  assert.equal((await handler({ ...event, body: '{"visibility":"PUBLIC","caption":"Change"}' })).statusCode, 400);
  const edited = JSON.parse((await handler(event)).body!).post;
  assert.equal(edited.caption, "Changed");
  assert.equal(edited.publicPreview, post.publicPreview);
  assert.equal(writes, 1);
});

test("preview edits are explicit, audience-checked and removable independently of captions", async t => {
  const { handler } = await import("./update-post.js");
  const patch = (data: unknown) => handler({
    ...request("PATCH /profiles/{username}/posts/{postId}", owner), body: JSON.stringify(data)
  });
  const text = "🖼".repeat(50);
  let writes = 0;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: { profileId: "creator", username: "creator" } };
    assert.ok(command instanceof UpdateCommand);
    const input = command.input;
    const values = input.ExpressionAttributeValues!;
    assert.equal(input.ReturnValues, "ALL_NEW");
    assert.match(input.ConditionExpression!, /profileId = :owner AND #status = :ready/);
    writes++;
    if (values[":publicPreview"]) {
      assert.match(input.ConditionExpression!, /#visibility IN \(:followers, :members\)/);
      assert.equal(values[":followers"], "FOLLOWERS");
      assert.equal(values[":members"], "MEMBERS");
      assert.match(input.UpdateExpression!, /publicPreview = :publicPreview/);
      assert.doesNotMatch(input.UpdateExpression!, /caption/);
      if (values[":publicPreview"] === "ineligible") {
        throw Object.assign(new Error("wrong audience"), { name: "ConditionalCheckFailedException" });
      }
      assert.equal(values[":publicPreview"], text);
      return { Attributes: { ...post, publicPreview: text } };
    }
    assert.match(input.UpdateExpression!, /REMOVE publicPreview/);
    assert.equal(values[":caption"], "Updated");
    return { Attributes: { ...post, caption: "Updated", publicPreview: undefined } };
  });
  for (const publicPreview of [null, 42, text + "a", "line\nline", "a\r", "a\u2028b", "a\u0000b"]) {
    assert.equal((await patch({ publicPreview })).statusCode, 400);
  }
  assert.equal((await patch({})).statusCode, 400);
  assert.equal(writes, 0);
  const edited = JSON.parse((await patch({ publicPreview: " " + text + " " })).body!).post;
  assert.equal(edited.caption, post.caption);
  assert.equal(edited.publicPreview, text);
  assert.equal("media" in edited, false);
  const removed = JSON.parse((await patch({ caption: "Updated", publicPreview: "  " })).body!).post;
  assert.equal("publicPreview" in removed, false);
  assert.equal((await patch({ publicPreview: "ineligible" })).statusCode, 400);
  assert.equal(writes, 3);
});
