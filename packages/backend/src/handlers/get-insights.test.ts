import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test, { type TestContext } from "node:test";
import { BatchGetCommand, GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { SSMClient } from "@aws-sdk/client-ssm";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { documentClient } from "../lib/dynamodb.js";
import { handler } from "./get-insights.js";

Object.assign(process.env, {
  POSTS_TABLE_NAME: "posts", PROFILES_TABLE_NAME: "profiles", MEDIA_BASE_URL: "https://cdn.test",
  MEDIA_SIGNING_KEY_PAIR_ID: "pair", MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME: "media"
});

const request = (profileId?: string) => ({
  requestContext: {
    authorizer: { lambda: { firebaseUid: "uid", userId: "viewer", profileId } }
  },
  queryStringParameters: { profileId: "other", limit: "50000" }
}) as unknown as APIGatewayProxyEventV2;

function post(id: number) {
  const createdAt = new Date(Date.UTC(2026, 0, 1) - id * 1000).toISOString();
  const postId = "post_" + id;
  return {
    postId, createdAt, profileId: "creator", status: "READY",
    PK: "POST#" + postId, SK: "METADATA",
    GSI1PK: "PROFILE#creator", GSI1SK: `POST#${createdAt}#${postId}`
  };
}

test("insights require an onboarded viewer and derive the creator from the authorizer", async t => {
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: { userId: "viewer", profileId: "creator" } };
    assert.ok(command instanceof QueryCommand);
    assert.equal(command.input.ExpressionAttributeValues?.[":profile"], "PROFILE#creator");
    assert.equal(command.input.IndexName, "GSI1");
    assert.equal(command.input.ScanIndexForward, false);
    return { Items: [] };
  });
  assert.equal((await handler({ ...request(), requestContext: {} } as APIGatewayProxyEventV2)).statusCode, 401);
  assert.equal((await handler(request())).statusCode, 403);
  const result = await handler(request("creator"));
  assert.equal(result.statusCode, 200);
  assert.equal(result.headers?.["cache-control"], "private, no-store");
  const page = JSON.parse(result.body!);
  assert.equal(new Date(page.asOf).toISOString(), page.asOf);
  assert.equal(page.partial, false);
  assert.deepEqual(page.posts, []);
});

function mockMediaSigning(t: TestContext) {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  t.mock.method(SSMClient.prototype, "send", async () => ({
    Parameter: { Value: privateKey.export({ type: "pkcs8", format: "pem" }) }
  }));
}

test("insights recheck base rows, preserve published order and expose only owner metrics and signed covers", async t => {
  const entries = Array.from({ length: 6 }, (_, i) => post(i));
  const [video, removed, other, stale, photo] = entries;
  mockMediaSigning(t);
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: { userId: "viewer", profileId: "creator" } };
    if (command instanceof QueryCommand) return { Items: entries };
    assert.ok(command instanceof BatchGetCommand);
    const batch = command.input.RequestItems!.posts;
    assert.equal(batch.ConsistentRead, true);
    assert.deepEqual(batch.Keys, entries.map(({ PK, SK }) => ({ PK, SK })));
    return { Responses: { posts: [
      { ...photo, media: [{ position: 1 }, { position: 0, gridPreview: { key: "cover.webp" } }] },
      { ...removed, status: "DELETED", caption: "hidden" },
      { ...other, profileId: "other", caption: "hidden" },
      { ...stale, GSI1SK: "moved", caption: "hidden" },
      {
        ...video, caption: "Private", publicPreview: "A first look", visibility: "MEMBERS", likeCount: 8, commentCount: 2,
        media: [{ type: "VIDEO", previewImage: { key: "poster.webp" }, originalKey: "original.mov" }]
      }
    ] } };
  });
  const result = await handler(request("creator"));
  const { posts, partial } = JSON.parse(result.body!);
  assert.equal(partial, false);
  assert.equal(posts.length, 2);
  const [first, second] = posts;
  assert.deepEqual({ ...first, thumbnailUrl: undefined }, {
    postId: video.postId, createdAt: video.createdAt, visibility: "MEMBERS", caption: "Private",
    publicPreview: "A first look", mediaType: "VIDEO", likeCount: 8, commentCount: 2, thumbnailUrl: undefined
  });
  assert.equal(new URL(first.thumbnailUrl).pathname, "/poster.webp");
  assert.ok(new URL(first.thumbnailUrl).searchParams.get("Signature"));
  assert.equal(second.visibility, "SIGNED_IN");
  assert.equal(second.mediaType, "IMAGE");
  assert.equal(second.likeCount, 0);
  assert.equal(new URL(second.thumbnailUrl).pathname, "/cover.webp");
  assert.doesNotMatch(result.body!, /original.mov|hidden/);
});

test("Studio, Saved and profiles agree on the ordered cover and its fallback dimensions", async t => {
  const { handler: profilePosts } = await import("./get-profile-posts.js");
  const { handler: social } = await import("./social.js");
  const owner = { PK: "PROFILE#creator", SK: "METADATA", profileId: "creator", userId: "viewer", username: "artist" };
  const photo = { mediaId: "cover", type: "IMAGE", processedKey: "photo.jpg", width: 1024, height: 768 };
  const gridPreview = { key: "grid.webp", width: 240, height: 180 };
  const previewImage = { key: "preview.webp", width: 600, height: 450 };
  const entries = [
    { ...post(0), media: [
      { ...photo, position: 1, processedKey: "second.jpg" },
      { ...photo, position: 0, previewImage, gridPreview }
    ] },
    { ...post(1), media: [{ ...photo, gridPreview, previewImage: { width: 1 } }] },
    { ...post(2), media: [{ mediaId: "clip", type: "VIDEO", thumbnailKey: "poster.jpg", width: 720, height: 480 }] },
    { ...post(3), media: [photo] }
  ];
  mockMediaSigning(t);
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: owner };
    if (command instanceof QueryCommand) return { Items: entries };
    assert.ok(command instanceof BatchGetCommand);
    return { Responses: command.input.RequestItems?.profiles ? { profiles: [owner] } : { posts: entries } };
  });

  const event = { ...request("creator"), pathParameters: { username: "artist" } };
  const studio = JSON.parse((await handler(event)).body!).posts;
  const saved = JSON.parse((await social({ ...event, routeKey: "GET /me/saved" })).body!).saved;
  const grid = JSON.parse((await profilePosts(event)).body!).posts;
  const expected = [previewImage, gridPreview, { key: "poster.jpg", width: 720, height: 480 },
    { key: "photo.jpg", width: 1024, height: 768 }];
  for (const [index, { key, width, height }] of expected.entries()) {
    const thumbnail = grid[index].thumbnail;
    for (const url of [studio[index].thumbnailUrl, saved[index].thumbnail, thumbnail.url]) {
      assert.equal(new URL(url).pathname, "/" + key);
      assert.ok(new URL(url).searchParams.has("Signature"));
    }
    assert.deepEqual([thumbnail.width, thumbnail.height], [width, height]);
    assert.equal("key" in thumbnail, false);
    assert.equal(studio[index].mediaType, thumbnail.type);
  }
});

for (const [firstPage, secondPage, more, expected, partial] of [
  [100, 0, false, 100, false],
  [100, 1, false, 100, true],
  [51, 49, false, 100, false],
  [33, 33, true, 66, true]
] as const) {
  test(`insights cap index reads after pages ${firstPage} + ${secondPage}, partial=${partial}`, async t => {
    let queries = 0;
    let batches = 0;
    const entries = Array.from({ length: firstPage + secondPage }, (_, i) => post(i));
    t.mock.method(documentClient, "send", async (command: unknown) => {
      if (command instanceof GetCommand) return { Item: { userId: "viewer", profileId: "creator" } };
      if (command instanceof QueryCommand) {
        queries++;
        assert.ok(queries <= 2);
        assert.equal(command.input.Limit, queries === 1 ? 100 : Math.min(100, 101 - firstPage));
        const cursor = { PK: entries[firstPage - 1].PK };
        if (queries === 1) return { Items: entries.slice(0, firstPage), LastEvaluatedKey: cursor };
        assert.deepEqual(command.input.ExclusiveStartKey, cursor);
        return { Items: entries.slice(firstPage), LastEvaluatedKey: more ? { PK: "later" } : undefined };
      }
      assert.ok(command instanceof BatchGetCommand);
      assert.ok(++batches <= 2);
      const keys = command.input.RequestItems!.posts.Keys!;
      assert.ok(keys.length <= 100);
      return { Responses: { posts: entries.filter(item => keys.some(key => key.PK === item.PK)).reverse() } };
    });
    const response = JSON.parse((await handler(request("creator"))).body!);
    assert.equal(queries, 2);
    assert.equal(response.partial, partial);
    assert.equal(response.posts.length, expected);
    assert.equal(response.posts[0].postId, "post_0");
    assert.equal(response.posts.at(-1).postId, "post_" + (expected - 1));
  });
}

test("private insight signing checks the active owner even when an identity is cached", async t => {
  let row: Record<string, unknown> | undefined;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    assert.ok(command instanceof GetCommand);
    assert.equal(command.input.ConsistentRead, true);
    assert.deepEqual(command.input.Key, { PK: "PROFILE#creator", SK: "METADATA" });
    return { Item: row };
  });
  for (row of [
    undefined, { profileId: "creator", userId: "other" },
    { profileId: "creator", userId: "viewer", status: "SUSPENDED" }
  ]) assert.equal((await handler(request("creator"))).statusCode, 404);
});
