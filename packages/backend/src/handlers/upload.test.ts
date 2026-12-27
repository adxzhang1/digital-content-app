import assert from "node:assert/strict";
import test from "node:test";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { SendMessageCommand } from "@aws-sdk/client-sqs";
import { documentClient } from "../lib/dynamodb.js";
import { sqsClient } from "../lib/sqs.js";
import { maxImageBytes, maxVideoBytes } from "../lib/upload-quota.js";

Object.assign(process.env, {
  AWS_REGION: "us-west-2", AWS_ACCESS_KEY_ID: "TEST", AWS_SECRET_ACCESS_KEY: "TEST",
  POSTS_TABLE_NAME: "posts", PROFILES_TABLE_NAME: "profiles",
  MEDIA_BUCKET_NAME: "media", POST_PROCESSING_QUEUE_URL: "queue",
  VIDEO_UPLOADS_PER_DAY: "13", STRIPE_MODE: "disabled",
  MEDIA_BASE_URL: "https://cdn.test", MEDIA_SIGNING_KEY_PAIR_ID: "test",
  MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME: "test"
});

function request(body: unknown, emailVerified = true) {
  return {
    requestContext: {
      authorizer: {
        lambda: { firebaseUid: "uid", userId: "viewer", profileId: "creator", emailVerified }
      }
    },
    body: JSON.stringify(body)
  } as unknown as APIGatewayProxyEventV2;
}

const video = { contentType: "video/mp4", sizeBytes: maxVideoBytes };
const image = { contentType: "image/png", sizeBytes: maxImageBytes };
const upload = { profileId: "creator", media: [video] };

test("unverified creators cannot spend upload quotas or obtain signed media grants", async t => {
  const { handler: reserve } = await import("./create-post-upload.js");
  const { handler: avatar } = await import("./create-profile-picture-upload.js");
  t.mock.method(documentClient, "send", () => assert.fail("unexpected database call"));
  for (const denied of [
    await reserve(request({ ...upload, emailVerified: true }, false)),
    await avatar(request({ ...image, emailVerified: true }, false))
  ]) {
    assert.equal(denied.statusCode, 403);
    assert.equal(JSON.parse(denied.body!).code, "EMAIL_VERIFICATION_REQUIRED");
  }
});

test("reject oversize posts and avatars, mixed media and other creators before issuing grants", async t => {
  const { handler: reserve } = await import("./create-post-upload.js");
  const { handler: avatar } = await import("./create-profile-picture-upload.js");
  t.mock.method(documentClient, "send", () => assert.fail("unexpected database call"));
  for (const media of [[video, image], [{ ...image, sizeBytes: maxImageBytes + 1 }],
    [{ ...video, sizeBytes: maxVideoBytes + 1 }], Array(11).fill(image)]) {
    assert.equal((await reserve(request({ ...upload, media }))).statusCode, 400);
  }
  assert.equal((await avatar(request({ ...image, sizeBytes: maxImageBytes + 1 }))).statusCode, 400);
  assert.equal((await reserve(request({ ...upload, profileId: "other" }))).statusCode, 403);
});

test("site and per-user limits are checked atomically with the reservation and quota errors return 429", async t => {
  const { handler } = await import("./create-post-upload.js");
  t.mock.method(documentClient, "send", async (command: unknown) => {
    assert.ok(command instanceof TransactWriteCommand);
    const items = command.input.TransactItems!;
    assert.deepEqual(items.slice(1).map(item => item.Update?.ExpressionAttributeValues?.[":max"]), [20, 5, 13]);
    assert.equal(items[3].Update?.Key?.PK, "UPLOAD_QUOTA#SITE");
    assert.match(items[3].Update?.Key?.SK, /^\d{4}-\d\d-\d\d#VIDEO$/);
    throw new TransactionCanceledException({
      $metadata: {}, message: "daily limit", CancellationReasons: [{}, {}, {}, { Code: "ConditionalCheckFailed" }]
    });
  });
  const denied = await handler(request(upload));
  assert.equal(denied.statusCode, 429);
  assert.equal(JSON.parse(denied.body!).code, "UPLOAD_LIMIT");
});

test("profile picture grants use a temporary prefix and debit the avatar quota", async t => {
  const { handler } = await import("./create-profile-picture-upload.js");
  t.mock.method(documentClient, "send", async (command: unknown) => {
    assert.ok(command instanceof TransactWriteCommand);
    const [image, check, quota] = command.input.TransactItems!;
    assert.match(image.Put?.Item?.originalKey, /^profiles\/original-v2\/creator\//);
    assert.equal(check.ConditionCheck?.Key?.PK, "PROFILE#creator");
    assert.equal(quota.Update?.ExpressionAttributeValues?.[":max"], 10);
    return {};
  });
  const result = await handler(request(image));
  assert.equal(result.statusCode, 200);
  const { upload, profilePicture } = JSON.parse(result.body!);
  assert.equal(upload.fields.key, profilePicture.originalKey);
});

test("finalization accepts only the exact unexpired reservation and a valid audience, then queues once", async t => {
  const { handler: reserve } = await import("./create-post-upload.js");
  const { handler: finalize } = await import("./finalize-post.js");
  let reservation: Record<string, unknown> | undefined;
  let queued = 0;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof TransactWriteCommand) {
      reservation = command.input.TransactItems![0].Put!.Item!;
      return {};
    }
    assert.ok(command instanceof UpdateCommand);
    assert.match(command.input.ConditionExpression!, /#status = :uploading AND profileId = :owner AND #media = :media AND expiresAt > :now/);
    assert.match(command.input.UpdateExpression!, /REMOVE expiresAt/);
    const values = command.input.ExpressionAttributeValues!;
    assert.equal(values[":visibility"], "FOLLOWERS");
    assert.equal(values[":owner"], "creator");
    assert.equal(values[":uploading"], "UPLOADING");
    if (queued || values[":media"][0].originalKey !== (reservation!.media as {originalKey: string}[])[0].originalKey) {
      throw Object.assign(new Error("reservation"), { name: "ConditionalCheckFailedException" });
    }
    assert.deepEqual(values[":media"], reservation!.media);
    return {};
  });
  t.mock.method(sqsClient, "send", async (command: unknown) => {
    assert.ok(command instanceof SendMessageCommand);
    assert.equal(JSON.parse(command.input.MessageBody!).postId, reservation!.postId);
    queued++;
    return {};
  });
  const result = await reserve(request(upload));
  const { postId, media } = JSON.parse(result.body!);
  assert.equal(reservation?.status, "UPLOADING");
  assert.match(media[0].originalKey, /^posts\/original-v2\/creator\//);
  const policy = JSON.parse(Buffer.from(media[0].upload.fields.Policy, "base64").toString());
  assert.ok(policy.conditions.some((rule: string[]) => rule[0] === "content-length-range" && Number(rule[2]) === maxVideoBytes));
  const entry = { profileId: "creator", postId, media, visibility: "FOLLOWERS" };
  assert.equal((await finalize(request({ ...entry, visibility: "SIGNED_IN" }))).statusCode, 400);
  assert.equal((await finalize(request({ ...entry, visibility: "MEMBERS" }))).statusCode, 403);
  const changed = { ...entry, media: [{ ...media[0], originalKey: "posts/original/creator/old.mp4" }] };
  assert.equal((await finalize(request(changed))).statusCode, 409);
  assert.equal((await finalize(request(entry))).statusCode, 201);
  assert.equal((await finalize(request(entry))).statusCode, 409);
  assert.equal(queued, 1);
});
