import assert from "node:assert/strict";
import test from "node:test";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { BatchGetCommand, GetCommand } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "../lib/dynamodb.js";

test("thumbnail batches only read requested IDs and only return ready posts for this profile", async t => {
  Object.assign(process.env, {
    POSTS_TABLE_NAME: "posts",
    PROFILES_TABLE_NAME: "profiles",
    MEDIA_BASE_URL: "https://cdn.test",
    MEDIA_SIGNING_KEY_PAIR_ID: "test",
    MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME: "test"
  });
  const { handler } = await import("./get-profile-posts.js");
  const event = (thumbnailIds: string) => ({
    requestContext: {
      authorizer: { lambda: { firebaseUid: "test", userId: "viewer", profileId: "viewer" } }
    },
    pathParameters: { username: "creator" },
    queryStringParameters: { thumbnailIds }
  }) as unknown as APIGatewayProxyEventV2;

  let batches = 0;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: { profileId: "creator", username: "creator" } };
    assert.ok(command instanceof BatchGetCommand);
    batches++;
    if (batches === 2) {
      assert.deepEqual(command.input.RequestItems?.posts.Keys, [{ PK: "POST#a", SK: "METADATA" }]);
      return { Responses: { posts: [
        { postId: "a", profileId: "creator", status: "READY", media: [] }
      ] } };
    }
    assert.deepEqual(command.input.RequestItems?.posts.Keys,
      ["a", "b", "c"].map(id => ({ PK: `POST#${id}`, SK: "METADATA" }))
    );
    return { Responses: { posts: [
      { postId: "b", profileId: "other", status: "READY" },
      { postId: "c", profileId: "creator", status: "DELETED" }
    ] }, UnprocessedKeys: { posts: { Keys: [{ PK: "POST#a", SK: "METADATA" }] } } };
  });

  const denied = { ...event("a"), requestContext: {} } as APIGatewayProxyEventV2;
  assert.equal((await handler(denied)).statusCode, 401);
  for (const invalid of ["", "a,,b", "a/b", Array(25).fill("a").join(",")]) {
    assert.equal((await handler(event(invalid))).statusCode, 400);
  }
  const result = await handler(event("a,b,c,a"));
  assert.equal(batches, 2);
  assert.deepEqual(JSON.parse(result.body!), { thumbnails: [{ postId: "a", thumbnail: null }] });
});
