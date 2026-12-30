import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test, { type TestContext } from "node:test";
import { SSMClient } from "@aws-sdk/client-ssm";
import { BatchGetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { documentClient } from "../lib/dynamodb.js";
import { feedIndexKeys, feedPartitions } from "../lib/feed-index.js";
import { feedPage } from "../lib/feed-page.js";
import { handler } from "./get-feed.js";

Object.assign(process.env, {
  POSTS_TABLE_NAME: "posts",
  PROFILES_TABLE_NAME: "profiles",
  SUBSCRIPTIONS_TABLE_NAME: "subscriptions",
  MEDIA_BASE_URL: "https://cdn.test",
  MEDIA_SIGNING_KEY_PAIR_ID: "test",
  MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME: "test",
  STRIPE_MODE: "test"
});

function event(
  routeKey: string, queryStringParameters: Record<string, string | undefined> = {}, signedIn = true
) {
  return {
    routeKey,
    requestContext: signedIn
      ? { authorizer: { lambda: { firebaseUid: "test", userId: "viewer", profileId: "self" } } }
      : {},
    queryStringParameters
  } as unknown as APIGatewayProxyEventV2;
}

const createdAt = "2026-10-01T06:00:00.000Z";
function post(id: string, visibility: string, profileId = "creator") {
  const metadata = { postId: id, visibility, profileId, createdAt };
  return {
    ...metadata, ...feedIndexKeys(metadata),
    PK: "POST#" + id, SK: "METADATA",
    GSI1PK: "PROFILE#" + profileId, GSI1SK: "POST#" + createdAt + "#" + id,
    status: "READY", likeCount: 3, commentCount: 2, caption: "caption-" + id,
    media: [{ mediaId: "image-" + id, type: "IMAGE", processedKey: "processed/" + id }]
  };
}
const follow = (id: string) => ({
  PK: "USER#viewer", SK: "SUBSCRIPTION#" + id, status: "ACTIVE"
});

type Row = Record<string, unknown>;

function mockStore(t: TestContext, posts: Row[], subscriptions: Row[] = []) {
  const profiles = [...new Set(posts.map(item => item.profileId).filter(Boolean))]
    .map(profileId => ({
      profileId, PK: "PROFILE#" + profileId, SK: "METADATA",
      userId: "user-" + profileId, username: profileId, displayName: "Creator", bio: "",
      email: "private@domain.test"
    }));
  const tables: Record<string, Row[]> = { posts, subscriptions, profiles };
  t.mock.method(SSMClient.prototype, "send", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    return { Parameter: { Value: privateKey.export({ format: "pem", type: "pkcs8" }) } };
  });
  return t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof BatchGetCommand) {
      const [[table, request]] = Object.entries(command.input.RequestItems!);
      assert.equal(request.ConsistentRead, true);
      const items = tables[table].filter(item =>
        request.Keys!.some(key => key.PK === item.PK && key.SK === item.SK));
      return { Responses: { [table]: items.reverse() } };
    }
    assert.ok(command instanceof QueryCommand);
    const { IndexName: index, Limit, ExpressionAttributeValues: values } = command.input;
    assert.ok(Limit && Limit <= 13);
    if (command.input.TableName === "subscriptions") {
      assert.equal(values![":user"], "USER#viewer");
      assert.equal(values![":prefix"], "SUBSCRIPTION#");
      const after = command.input.ExclusiveStartKey?.SK ?? "";
      const items = subscriptions.filter(item => String(item.SK).startsWith("SUBSCRIPTION#") &&
        String(item.SK) > after);
      return { Items: items.slice(0, Limit) };
    }
    assert.equal(command.input.ScanIndexForward, false);
    assert.ok(index === "GSI1" || index === "GSI2");
    const sk = index + "SK";
    const items = posts.filter(item =>
      item[index + "PK"] === values![":partition"] &&
      String(item[sk]) < (values![":before"] ?? "Z"))
      .sort((a, b) => String(a[sk]) > String(b[sk]) ? -1 : 1);
    return { Items: items.slice(0, Limit).map(item => ({ PK: item.PK, [sk]: item[sk] })) };
  });
}

test("invalid options and unauthorized routes stop before database work", async t => {
  const send = mockStore(t, []);
  assert.equal((await handler(event("GET /feed", {}, false))).statusCode, 401);
  for (const query of [
    { limit: "0" }, { limit: "13" }, { limit: "1.5" }, { following: "1" },
    { following: "true" }, { cursor: "garbage" }, { cursor: "a".repeat(513) },
    { cursor: Buffer.from('{"following":false,"partition":"PROFILE#test"}').toString("base64url") }
  ]) assert.equal((await handler(event("GET /discover", query))).statusCode, 400);
  assert.equal(send.mock.callCount(), 0);
});

test("discovery ignores viewer context and never signs locked, deleted or legacy media", async t => {
  const legacy = { ...post("legacy", "PUBLIC"), visibility: undefined };
  assert.equal(feedIndexKeys(legacy), undefined);
  assert.equal(feedIndexKeys(post("a", "SIGNED_IN")), undefined);
  assert.equal(feedIndexKeys(post("b", "invalid")), undefined);
  const send = mockStore(t, [
    post("a", "PUBLIC"), { ...post("b", "FOLLOWERS"), publicPreview: "Inside the studio" },
    post("c", "MEMBERS", "self"),
    { ...post("d", "PUBLIC"), status: "DELETED" }, legacy
  ], [follow("creator")]);
  const response = await handler(event("GET /discover"));
  assert.equal(response.statusCode, 200);
  const { posts } = JSON.parse(response.body!);
  assert.deepEqual(posts.map((row: Row) => row.postId), ["c", "b", "a"]);
  assert.deepEqual(posts.map((row: Row) => row.locked), [true, true, false]);
  assert.deepEqual(posts[0].media, []);
  assert.equal("publicPreview" in posts[0], false);
  assert.equal(posts[1].publicPreview, "Inside the studio");
  assert.deepEqual(posts[1].media, []);
  assert.equal(posts[1].caption, "");
  assert.equal(posts[1].commentCount, 0);
  assert.match(posts[2].media[0].url, /^https:\/\/cdn\.test\/processed\/a\?/);
  assert.equal(posts[2].profile.username, "creator");
  assert.equal("userId" in posts[2].profile, false);
  assert.doesNotMatch(response.body!, /caption-[bcd]|image-[bcd]|legacy|private@/);
  assert.equal(send.mock.callCount(), feedPartitions.length + 2);
});

test("authenticated feed checks current grants, owner access, likes and saves", async t => {
  mockStore(t, [
    post("c", "MEMBERS", "self"), post("b", "FOLLOWERS"),
    { ...post("a", "MEMBERS"), publicPreview: "Limited edition" },
    { PK: "POST#b", SK: "LIKE#viewer" }, { PK: "USER#viewer", SK: "SAVED#b" }
  ], [follow("creator")]);
  const response = await handler(event("GET /feed"));
  assert.equal(response.headers?.["cache-control"], "private, no-store");
  const { posts } = JSON.parse(response.body!);
  assert.deepEqual(posts.map((row: Row) => row.locked), [false, false, true]);
  assert.equal(posts[1].liked, true);
  assert.equal(posts[1].saved, true);
  assert.equal(posts[1].commentCount, 2);
  assert.equal(posts[2].caption, "");
  assert.equal(posts[2].publicPreview, "Limited edition");
  assert.deepEqual(posts[2].media, []);
});

test("a cursor merges shards with equal timestamps without skips or repeats", async t => {
  mockStore(t, ["a", "b", "c", "d", "e"].map(id => post(id, "PUBLIC")));
  const page = async (cursor?: string) => {
    const query = { limit: "2", ...(cursor && { cursor }) };
    return JSON.parse((await handler(event("GET /discover", query))).body!);
  };
  const first = await page();
  const second = await page(first.nextCursor);
  const third = await page(second.nextCursor);
  assert.deepEqual([...first.posts, ...second.posts, ...third.posts].map(item => item.postId),
    ["e", "d", "c", "b", "a"]);
  assert.equal(third.nextCursor, undefined);
  assert.equal((await handler(event("GET /feed", {
    following: "true", cursor: first.nextCursor
  }))).statusCode, 400);
});

test("following merges only followed creators and can move past an empty group", async t => {
  const follows = Array.from({ length: 14 }, (_, i) => follow("p" + (10 + i)));
  mockStore(t, [
    post("a", "FOLLOWERS", "p22"), post("b", "PUBLIC", "p23"), post("c", "PUBLIC")
  ], follows);
  const first = await handler(event("GET /feed", { following: "true" }));
  const { posts, nextCursor, followingPage } = JSON.parse(first.body!);
  assert.deepEqual(posts, []);
  assert.ok(nextCursor);
  assert.deepEqual(followingPage, { nextGroup: nextCursor });
  const second = await handler(event("GET /feed", { following: "true", cursor: nextCursor }));
  const page = JSON.parse(second.body!);
  assert.deepEqual(page.posts.map((row: Row) => row.postId), ["b", "a"]);
  assert.equal(page.nextCursor, undefined);
  assert.deepEqual(page.followingPage, {});
});

async function followingPage(cursor?: string) {
  const result = await handler(event("GET /feed", { following: "true", limit: "1", cursor }));
  assert.equal(result.statusCode, 200);
  return JSON.parse(result.body!);
}

test("following can rotate through a short last group and independently resume both timelines", async t => {
  const follows = Array.from({ length: 13 }, (_, i) => follow("p" + (10 + i)));
  mockStore(t, [
    post("z", "FOLLOWERS", "p10"), post("x", "FOLLOWERS", "p10"),
    post("w", "FOLLOWERS", "p22"), post("v", "MEMBERS", "p22")
  ], follows);
  const first = await followingPage();
  const last = await followingPage(first.followingPage.nextGroup);
  const resumed = await followingPage(first.followingPage.moreHere);
  const done = await followingPage(last.followingPage.moreHere);
  assert.deepEqual([first, last, resumed, done].map(page => page.posts[0].postId), ["z", "w", "x", "v"]);
  assert.equal(done.posts[0].locked, true);
  assert.deepEqual(resumed.followingPage, {});
  assert.deepEqual(done.followingPage, {});
  assert.equal((await followingPage(first.nextCursor)).posts[0].postId, "x");
  for (const route of ["GET /discover", "GET /feed"]) {
    const denied = await handler(event(route, { cursor: first.followingPage.moreHere }));
    assert.equal(denied.statusCode, 400);
  }
});

test("unfollowing between turns cannot pull in another group or retain access", async t => {
  const follows = Array.from({ length: 13 }, (_, i) => follow("p" + (10 + i)));
  mockStore(t, [
    post("z", "FOLLOWERS", "p10"), post("y", "FOLLOWERS", "p10"), post("x", "PUBLIC", "p22")
  ], follows);
  const first = await followingPage();
  follows.shift();
  const next = await followingPage(first.followingPage.moreHere);
  assert.deepEqual(next.posts, []);
  assert.deepEqual(next.followingPage, {});
  assert.equal((await followingPage(first.followingPage.nextGroup)).posts[0].postId, "x");
});

test("adding an earlier follow preserves displaced creators at the original post boundary", async t => {
  const follows = Array.from({ length: 12 }, (_, i) => follow("p" + (11 + i)));
  mockStore(t, [
    post("z", "PUBLIC", "p22"), post("y", "PUBLIC", "p22"), post("x", "PUBLIC", "p11")
  ], follows);
  const first = await followingPage();
  follows.unshift(follow("p10"));
  const next = await followingPage(first.followingPage.moreHere);
  const displaced = await followingPage(next.followingPage.nextGroup);
  assert.deepEqual([first, next, displaced].map(page => page.posts[0].postId), ["z", "x", "y"]);
  assert.deepEqual(displaced.followingPage, {});
});

test("maximum-length rotated continuations round-trip and reject inverted ranges", async t => {
  const names = Array.from({ length: 13 }, (_, i) => String(10 + i).padStart(100, "a"));
  const last = names.at(-1)!;
  mockStore(t, [post("z".repeat(100), "PUBLIC", last), post("x", "PUBLIC", last)], names.map(follow));
  const first = await followingPage();
  const next = await followingPage(first.followingPage.nextGroup);
  const cursor = next.followingPage.moreHere;
  assert.ok(cursor.length <= 512);
  assert.equal((await followingPage(cursor)).posts[0].postId, "x");
  const invalid = JSON.parse(Buffer.from(cursor, "base64url").toString());
  invalid.after = invalid.end;
  const denied = await handler(event("GET /feed", {
    following: "true", cursor: Buffer.from(JSON.stringify(invalid)).toString("base64url")
  }));
  assert.equal(denied.statusCode, 400);
});

test("an early DynamoDB page boundary cannot skip unseen posts in another partition", async t => {
  const older = post("a", "PUBLIC");
  const boundary = post("d", "PUBLIC");
  t.mock.method(documentClient, "send", async (command: unknown) => {
    assert.ok(command instanceof QueryCommand);
    const partition = command.input.ExpressionAttributeValues![":partition"];
    if (partition === boundary.GSI2PK) {
      return { Items: [boundary], LastEvaluatedKey: { GSI2SK: boundary.GSI2SK } };
    }
    return { Items: partition === older.GSI2PK ? [older] : [] };
  });
  const page = await feedPage({ following: false, limit: 8 });
  assert.deepEqual(page.candidates.map(item => item.PK), [boundary.PK]);
  assert.ok(page.nextCursor);
});
