import assert from "node:assert/strict";
import test from "node:test";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { BatchGetCommand, GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { SSMClient } from "@aws-sdk/client-ssm";
import { documentClient } from "../lib/dynamodb.js";
import { feedIndexKeys } from "../lib/feed-index.js";
import { getProfileByUsername } from "../lib/profiles.js";

Object.assign(process.env, {
  PROFILES_TABLE_NAME: "profiles", POSTS_TABLE_NAME: "posts", USERS_TABLE_NAME: "users",
  SUBSCRIPTIONS_TABLE_NAME: "subscriptions", STRIPE_MODE: "test",
  MEDIA_BASE_URL: "https://cdn.test", MEDIA_SIGNING_KEY_PAIR_ID: "test",
  MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME: "test"
});

const viewer = { firebaseUid: "uid", userId: "u_one", profileId: "p_one" };
const creator = {
  PK: "PROFILE#p_one", SK: "METADATA", userId: "u_one", profileId: "p_one",
  username: "artist", displayName: "Artist", image: { processedKey: "private-avatar" }
};
const metadata = {
  postId: "photo", profileId: creator.profileId, visibility: "PUBLIC", createdAt: "2026-01-01T00:00:00.000Z"
};
const post = {
  ...metadata, ...feedIndexKeys(metadata), PK: "POST#photo", SK: "METADATA",
  status: "READY", caption: "Private", media: [{ processedKey: "private-photo" }]
};
function event(routeKey: string) {
  return {
    routeKey, requestContext: { http: { method: routeKey.split(" ")[0] }, authorizer: { lambda: viewer } },
    pathParameters: { username: "artist", profileId: creator.profileId, postId: post.postId, orbitId: "1" }
  } as unknown as APIGatewayProxyEventV2;
}

test("lookup requires a current alias, matching profile ID and an active or legacy profile", async t => {
  let row: Record<string, unknown> = creator;
  let alias: Record<string, unknown> = { profileId: creator.profileId };
  t.mock.method(documentClient, "send", async (command: unknown) => {
    assert.ok(command instanceof GetCommand);
    assert.equal(command.input.ConsistentRead, true);
    return { Item: command.input.Key!.PK === "USERNAME#artist" ? alias : row };
  });
  const lookup = () => getProfileByUsername("profiles", "artist");
  assert.equal(await lookup(), creator);
  row = { ...creator, status: "ACTIVE" };
  assert.equal(await lookup(), row);
  for (const change of [
    { username: "renamed" }, { profileId: "p_other" }, { status: "SUSPENDED" },
    { status: "REMOVED" }, { status: null }, { deletedAt: "yesterday" }
  ]) {
    row = { ...creator, ...change };
    assert.equal(await lookup(), undefined);
  }
  row = creator;
  alias = { profileId: creator.profileId, deletedAt: "yesterday" };
  assert.equal(await lookup(), undefined);
});

test("unavailable creators are omitted before content, thumbnails, avatars or comment bodies can be shared", async t => {
  const { handler: list } = await import("./get-profile-posts.js");
  const { handler: detail } = await import("./get-post-detail.js");
  const { handler: feed } = await import("./get-feed.js");
  const { handler: social } = await import("./social.js");
  const { handler: follow } = await import("./update-profile-subscription.js");
  const { handler: orbits } = await import("./orbits.js");
  const { handler: following } = await import("./get-subscriptions.js");
  let row: Record<string, unknown> | undefined;
  t.mock.method(SSMClient.prototype, "send", () => assert.fail("unexpected media signing"));
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      assert.equal(command.input.ConsistentRead, true);
      if (command.input.TableName === "posts") return { Item: post };
      return { Item: command.input.Key!.PK === "USERNAME#artist" ? { profileId: creator.profileId } : row };
    }
    if (command instanceof QueryCommand) {
      if (command.input.IndexName === "GSI2") {
        const match = command.input.ExpressionAttributeValues?.[":partition"] === post.GSI2PK;
        return { Items: match ? [post] : [] };
      }
      if (command.input.TableName === "subscriptions") {
        return { Items: [{ SK: "SUBSCRIPTION#p_one", status: "ACTIVE" }] };
      }
      assert.equal(command.input.ExpressionAttributeValues?.[":prefix"], "SAVED#");
      return { Items: [{ postId: post.postId }] };
    }
    assert.ok(command instanceof BatchGetCommand, "no writes for unavailable creators");
    if (command.input.RequestItems?.profiles) {
      assert.equal(command.input.RequestItems.profiles.ConsistentRead, true);
      return { Responses: { profiles: row ? [row] : [] } };
    }
    return { Responses: { posts: [post] } };
  });
  for (row of [{ ...creator, status: "SUSPENDED" }, { ...creator, deletedAt: "yesterday" }, undefined]) {
    const refresh = event("GET /profiles/{username}/posts");
    refresh.queryStringParameters = { thumbnailIds: "photo" };
    const create = event("PUT /me/orbits/{orbitId}");
    create.body = JSON.stringify({ title: "View", theme: "ocean", profileIds: ["p_one"] });
    for (const result of [
      await list(refresh), await list(event("GET /public/profiles/{username}/posts")),
      await detail(event("GET /public/profiles/{username}/posts/{postId}")),
      await detail(event("GET /profiles/{username}/posts/{postId}")),
      await social(event("GET /posts/{postId}/comments"))
    ]) assert.equal(result.statusCode, 404);
    assert.equal((await follow(event("PUT /subscriptions/profile/{profileId}"))).statusCode, 404);
    assert.equal((await orbits(create)).statusCode, 400);
    assert.deepEqual(JSON.parse((await feed(event("GET /discover"))).body!).posts, []);
    assert.deepEqual(JSON.parse((await following(event("GET /me/subscriptions"))).body!).profiles, []);
    assert.deepEqual(JSON.parse((await social(event("GET /me/saved"))).body!).saved, [{ postId: "photo" }]);
  }
});

test("a private account can reach billing after suspension without editing or switching the owning identity", async t => {
  const { handler: account } = await import("./get-current-user.js");
  const { handler: edit } = await import("./update-current-profile.js");
  let owner = viewer.userId;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      assert.equal(command.input.ConsistentRead, true);
      return { Item: { ...creator, userId: owner, status: "SUSPENDED" } };
    }
    assert.ok(command instanceof UpdateCommand);
    assert.match(command.input.ConditionExpression!, /attribute_not_exists\(deletedAt\)/);
    assert.equal(command.input.ExpressionAttributeValues?.[":ownerUser"], viewer.userId);
    assert.equal(command.input.ExpressionAttributeValues?.[":active"], "ACTIVE");
    throw Object.assign(new Error("suspended"), { name: "ConditionalCheckFailedException" });
  });
  const result = await account(event("GET /me"));
  assert.equal(result.statusCode, 200);
  assert.doesNotMatch(result.body!, /private-avatar/);
  const update = { ...event("PATCH /me/profile"), body: JSON.stringify({ displayName: "Name", bio: "" }) };
  assert.equal((await edit(update)).statusCode, 404);
  owner = "other";
  assert.equal((await account(event("GET /me"))).statusCode, 404);
});
