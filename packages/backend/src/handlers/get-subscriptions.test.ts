import assert from "node:assert/strict";
import test from "node:test";
import { BatchGetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { documentClient } from "../lib/dynamodb.js";
import { handler } from "./get-subscriptions.js";

test("following pages scope cursors to the viewer's free subscriptions and restore profile order", async t => {
  Object.assign(process.env, {
    PROFILES_TABLE_NAME: "profiles",
    SUBSCRIPTIONS_TABLE_NAME: "subscriptions",
    MEDIA_BASE_URL: "https://cdn.test",
    MEDIA_SIGNING_KEY_PAIR_ID: "test",
    MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME: "test"
  });
  const event = (cursor?: string) => ({
    requestContext: {
      authorizer: { lambda: { firebaseUid: "uid", userId: "viewer", profileId: "self" } }
    },
    queryStringParameters: { cursor }
  }) as unknown as APIGatewayProxyEventV2;
  const send = t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof BatchGetCommand) {
      const keys = command.input.RequestItems!.profiles.Keys!;
      assert.equal(keys.length, 60);
      return {
        Responses: {
          profiles: keys.reverse().map(key => ({ ...key, profileId: key.PK.slice("PROFILE#".length) }))
        }
      };
    }
    assert.ok(command instanceof QueryCommand);
    assert.equal(command.input.Limit, 61);
    assert.deepEqual(command.input.ExclusiveStartKey, {
      PK: "USER#viewer", SK: "SUBSCRIPTION#p09"
    });
    assert.equal(command.input.ExpressionAttributeValues?.[":prefix"], "SUBSCRIPTION#");
    return { Items: Array.from({ length: 61 }, (_, i) => ({
      SK: `SUBSCRIPTION#p${i + 10}`, status: "ACTIVE"
    })) };
  });
  assert.equal((await handler(event("MEMBERSHIP#p09"))).statusCode, 400);
  assert.equal(send.mock.callCount(), 0);
  const result = await handler(event("p09"));
  const { profiles, nextCursor } = JSON.parse(result.body!);
  assert.equal(profiles.length, 60);
  assert.equal(profiles[0].profileId, "p10");
  assert.equal(profiles[59].profileId, "p69");
  assert.equal(nextCursor, "p69");
});
