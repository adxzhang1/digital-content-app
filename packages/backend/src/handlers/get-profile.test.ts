import test from "node:test";
import assert from "node:assert/strict";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "../lib/dynamodb.js";

test("high-volume creators return bounded totals with explicit truncation", async t => {
  Object.assign(process.env, {
    POSTS_TABLE_NAME: "posts", PROFILES_TABLE_NAME: "profiles",
    MEDIA_BASE_URL: "https://cdn.test", MEDIA_SIGNING_KEY_PAIR_ID: "test",
    MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME: "test"
  });
  const { handler } = await import("./get-profile.js");
  const event = { pathParameters: { username: "creator" } } as unknown as APIGatewayProxyEventV2;
  let queries = 0;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: { profileId: "creator", username: "creator", userId: "private" } };
    assert.ok(command instanceof QueryCommand);
    assert.equal(command.input.ScanIndexForward, false);
    assert.equal(command.input.Limit, 101);
    queries++;
    return { Items: Array(101).fill({ likeCount: 20 }), LastEvaluatedKey: { PK: "next" } };
  });
  const result = await handler(event);
  assert.equal(queries, 1);
  assert.doesNotMatch(result.body!, /private|userId/);
  assert.deepEqual(JSON.parse(result.body!).profile.counts, { posts: 100, likes: "2,000", partial: true });
});
