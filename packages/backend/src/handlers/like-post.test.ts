import test from "node:test";
import assert from "node:assert/strict";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { GetCommand, QueryCommand, TransactGetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "../lib/dynamodb.js";

Object.assign(process.env, {
  POSTS_TABLE_NAME: "posts", PROFILES_TABLE_NAME: "profiles",
  MEDIA_BASE_URL: "https://cdn.test", MEDIA_SIGNING_KEY_PAIR_ID: "test",
  MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME: "test"
});

const event = (method: string) => ({
  requestContext: {
    http: { method },
    authorizer: { lambda: { firebaseUid: "uid", userId: "viewer", profileId: "other" } }
  },
  pathParameters: { username: "creator", postId: "abc" }
}) as unknown as APIGatewayProxyEventV2;

test("only a viewer's own marker can change the count, even after a repeated request", async t => {
  const {handler} = await import("./like-post.js");
  const detail = await import("./get-post-detail.js");
  const post = {profileId:"creator", postId:"abc", status:"READY", likeCount:7,media:[]};
  let liked = false;
  t.mock.method(documentClient,"send",async (command:unknown)=>{
    if(command instanceof GetCommand) return {Item:{profileId:"creator",username:"creator"}};
    if(command instanceof TransactGetCommand) {
      assert.equal(command.input.TransactItems?.[1].Get?.Key?.SK,"LIKE#viewer");
      return {Responses:[{Item:post},{Item:liked?{}:undefined}]};
    }
    assert.ok(command instanceof TransactWriteCommand);
    const [counter, marker] = command.input.TransactItems!;
    assert.equal(counter.Update?.Key?.PK, "POST#abc");
    assert.equal(counter.Update?.ExpressionAttributeValues?.[":profile"],"creator");
    const add = Boolean(marker.Put);
    assert.equal(marker.Put?.Item?.SK ?? marker.Delete?.Key?.SK, "LIKE#viewer");
    assert.equal(marker.Put?.ConditionExpression ?? marker.Delete?.ConditionExpression,
      add ? "attribute_not_exists(PK)" : "attribute_exists(PK) AND attribute_not_exists(activityId)");
    if(add===liked) throw new TransactionCanceledException({$metadata:{},message:"repeat", CancellationReasons:[{}, {Code:"ConditionalCheckFailed"}]});
    liked = add;
    post.likeCount += Number(counter.Update?.ExpressionAttributeValues?.[":delta"]);
    return {};
  });
  for(const method of ["POST","POST","DELETE","DELETE"]) {
    const result = await handler(event(method));
    assert.equal(result.statusCode,200);
    const current = JSON.parse((await detail.handler(event("GET"))).body!).post;
    assert.equal(current.liked,method==="POST");
    assert.equal(current.likeCount,method==="POST"?8:7);
  }
  const denied = {...event("POST"),requestContext:{}} as APIGatewayProxyEventV2;
  assert.equal((await handler(denied)).statusCode,401);
});

test("profile totals cover all pages of the published index",async t=>{
  const {handler} = await import("./get-profile.js");
  t.mock.method(documentClient,"send",async (command:unknown)=>{
    if(command instanceof GetCommand) return {Item:{profileId:"creator",username:"creator"}};
    assert.ok(command instanceof QueryCommand);
    assert.equal(command.input.ExpressionAttributeValues?.[":profile"],"PROFILE#creator");
    return command.input.ExclusiveStartKey ? {Items:[{likeCount:2}]} : {Items:[{}, {likeCount:999}], LastEvaluatedKey:{PK:"next"}};
  });
  const result = await handler(event("GET"));
  assert.deepEqual(JSON.parse(result.body!).profile.counts,{posts:3,likes:"1,001"});
});

test("a legacy unlike racing a new reaction preserves the replacement marker and count", async t => {
  const { handler } = await import("./like-post.js");
  const post = { profileId: "creator", postId: "abc", status: "READY", likeCount: 1 };
  let reads = 0;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: { profileId: post.profileId, username: "creator" } };
    if (command instanceof TransactGetCommand) {
      const item = reads++ === 0 ? {} : { activityId: "new-like" };
      return { Responses: [{ Item: post }, { Item: item }] };
    }
    assert.ok(command instanceof TransactWriteCommand);
    const items = command.input.TransactItems!;
    assert.equal(items.length, 2);
    assert.equal(items[1].Delete?.ConditionExpression,
      "attribute_exists(PK) AND attribute_not_exists(activityId)");
    throw new TransactionCanceledException({
      $metadata: {}, message: "Replaced marker",
      CancellationReasons: [{}, { Code: "ConditionalCheckFailed" }]
    });
  });
  const result = await handler(event("DELETE"));
  assert.equal(result.statusCode, 200);
  assert.equal(reads, 2);
  const body = JSON.parse(result.body!);
  assert.equal(body.liked, true);
  assert.equal(body.likeCount, 1);
});
