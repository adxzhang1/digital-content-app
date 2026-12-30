import assert from "node:assert/strict";
import test from "node:test";
import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { GetCommand, TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "./dynamodb.js";
import { sqsClient } from "./sqs.js";
import { processingMedia, queueMedia } from "./media-handoff.js";
import { transitionPost } from "./publish-post.js";

const job = { postId: "post" };
const staged = { ...job, status: "UPLOADING", queueTicket: "receipt" };
const submission = {
  table: "posts", queue: "queue", job, owner: "creator",
  condition: "expiresAt > :now", assignments: "title = :title", values: { ":title": "private" }
};

test("a send timeout leaves an expiring reservation and never writes a failure", async t => {
  const db = t.mock.method(documentClient, "send", async () => ({ Attributes: staged }));
  t.mock.method(sqsClient, "send", async () => { throw new Error("ambiguous send"); });
  assert.deepEqual(await queueMedia(submission), { status: "unavailable" });
  assert.equal(db.mock.callCount(), 1);
});

test("a failed confirmation after SQS acknowledgement can be completed by the worker", async t => {
  t.mock.method(console, "warn", () => {});
  let checks = 0;
  t.mock.method(sqsClient, "send", async () => ({}));
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: staged };
    assert.ok(command instanceof UpdateCommand);
    if (!command.input.ExpressionAttributeValues?.[":processing"]) return { Attributes: staged };
    checks++;
    if (checks === 1) throw new Error("confirmation lost");
    assert.equal(command.input.ExpressionAttributeValues[":ticket"], staged.queueTicket);
    return { Attributes: { ...job, status: "PROCESSING" } };
  });
  assert.equal((await queueMedia(submission)).status, "queued");
  assert.equal((await processingMedia("posts", job, staged.queueTicket))?.status, "PROCESSING");
  assert.equal(checks, 2);
});

test("missing, wrong and unrelated delivery receipts cannot promote an upload", async t => {
  t.mock.method(documentClient, "send", async (command: unknown) => {
    assert.ok(command instanceof GetCommand);
    return { Item: staged };
  });
  assert.equal(await processingMedia("posts", job), undefined);
  assert.equal(await processingMedia("posts", job, "wrong"), undefined);
  assert.equal(await processingMedia("posts", { postId: "other" }, staged.queueTicket), undefined);
  assert.equal(await processingMedia("profiles", { imageId: "x", profileId: "creator" }, staged.queueTicket), undefined);
});

test("the sole delivery reads the winner if the sender confirms between read and write", async t => {
  let reads = 0;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      assert.equal(command.input.ConsistentRead, true);
      return { Item: reads++ === 0 ? staged : { ...job, status: "PROCESSING" } };
    }
    throw new ConditionalCheckFailedException({ $metadata: {}, message: "confirmed" });
  });
  assert.equal((await processingMedia("posts", job, staged.queueTicket))?.status, "PROCESSING");
  assert.equal(reads, 2);
});

test("cooldowns are visible only to the profile that owns an outstanding upload", async t => {
  let owner = "other";
  t.mock.method(documentClient, "send", async () => {
    throw new ConditionalCheckFailedException({
      $metadata: {}, message: "staged", Item: {
        profileId: { S: owner }, status: { S: "UPLOADING" },
        queueRetryAt: { N: String(Math.floor(Date.now() / 1000) + 8) }
      }
    });
  });
  t.mock.method(sqsClient, "send", async () => assert.fail("unexpected retry"));
  assert.deepEqual(await queueMedia(submission), { status: "conflict" });
  owner = "creator";
  assert.deepEqual(await queueMedia(submission), { status: "cooldown" });
});

test("claim and publication verify the uploading account in the same write", async t => {
  process.env.PROFILES_TABLE_NAME = "profiles";
  t.mock.method(documentClient, "send", async (command: unknown) => {
    assert.ok(command instanceof TransactWriteCommand);
    const [row, check] = command.input.TransactItems!;
    assert.match(row.Update!.ConditionExpression!, /userId = :user/);
    assert.equal(row.Update!.ExpressionAttributeValues![":user"], "owner");
    assert.match(check.ConditionCheck!.ConditionExpression!, /userId = :ownerUser/);
    assert.equal(check.ConditionCheck!.ExpressionAttributeValues![":ownerUser"], "owner");
    return {};
  });
  for (const claimVideo of [false, true]) {
    const result = await transitionPost("posts", { ...job, userId: "owner", profileId: "creator" }, {
      claimVideo, UpdateExpression: "SET marker = :marker", ExpressionAttributeValues: { ":marker": true }
    });
    assert.equal(result, true);
  }
});
