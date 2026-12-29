import assert from "node:assert/strict";
import test from "node:test";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { GetCommand, TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { SendMessageCommand } from "@aws-sdk/client-sqs";
import { documentClient } from "../lib/dynamodb.js";
import { sqsClient } from "../lib/sqs.js";
import { maxImageBytes, maxVideoBytes } from "@digital-content/core/media";
import { uploadQuotas } from "../lib/upload-quota.js";

Object.assign(process.env, {
  AWS_REGION: "us-west-2", AWS_ACCESS_KEY_ID: "TEST", AWS_SECRET_ACCESS_KEY: "TEST",
  POSTS_TABLE_NAME: "posts", PROFILES_TABLE_NAME: "profiles",
  MEDIA_BUCKET_NAME: "media", POST_PROCESSING_QUEUE_URL: "queue",
  VIDEO_UPLOADS_PER_DAY: "13", STRIPE_MODE: "disabled", IMAGE_UPLOAD_MIB_PER_DAY: "100",
  PROFILE_PICTURE_PROCESSING_QUEUE_URL: "avatars",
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

test("post status hides expired reservations before asynchronous TTL deletion", async t => {
  const { handler } = await import("./get-post-status.js");
  const event = { ...request({}), pathParameters: { postId: "id" } };
  let expiresAt = Math.floor(Date.now() / 1000) - 1;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    assert.ok(command instanceof GetCommand);
    assert.equal(command.input.ConsistentRead, true);
    return { Item: { profileId: "creator", postId: "id", status: "UPLOADING", expiresAt } };
  });
  assert.equal((await handler(event)).statusCode, 404);
  expiresAt += 3600;
  assert.equal((await handler(event)).statusCode, 200);
});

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
    assert.deepEqual(items.slice(2).map(item => item.Update?.ExpressionAttributeValues?.[":remaining"]), [19, 4, 12]);
    assert.equal(items[4].Update?.Key?.PK, "UPLOAD_QUOTA#SITE");
    assert.match(items[4].Update?.Key?.SK, /^\d{4}-\d\d-\d\d#VIDEO$/);
    throw new TransactionCanceledException({
      $metadata: {}, message: "daily limit", CancellationReasons: [{}, {}, {}, {}, { Code: "ConditionalCheckFailed" }]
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
    const [image, check, quota, global] = command.input.TransactItems!;
    assert.match(image.Put?.Item?.originalKey, /^profiles\/original-v2\/creator\//);
    assert.equal(check.ConditionCheck?.Key?.PK, "PROFILE#creator");
    assert.equal(image.Put?.Item?.userId, "viewer");
    assert.equal(quota.Update?.ExpressionAttributeValues?.[":remaining"], 9);
    assert.ok(image.Put?.Item?.uploadExpiresAt > Date.now() / 1000 + 3500);
    assert.equal(global.Update?.Key?.PK, "UPLOAD_QUOTA#SITE");
    assert.match(global.Update?.Key?.SK, /#IMAGE_BYTES$/);
    assert.equal(global.Update?.ExpressionAttributeValues?.[":debit"], maxImageBytes);
    assert.equal(global.Update?.ExpressionAttributeValues?.[":remaining"], 9 * maxImageBytes);
    return {};
  });
  const result = await handler(request(image));
  assert.equal(result.statusCode, 200);
  const { upload, profilePicture } = JSON.parse(result.body!);
  assert.equal(upload.fields.key, profilePicture.originalKey);
  assert.equal(profilePicture.userId, undefined);
});

test("finalization accepts only the exact unexpired reservation and a valid audience, then queues once", async t => {
  const { handler: reserve } = await import("./create-post-upload.js");
  const { handler: finalize } = await import("./finalize-post.js");
  let reservation: Record<string, unknown> | undefined;
  let queued = 0;
  let ticket: string;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof TransactWriteCommand) {
      reservation = command.input.TransactItems![0].Put!.Item!;
      return {};
    }
    if (command instanceof GetCommand) return { Item: { userId: "viewer", profileId: "creator" } };
    assert.ok(command instanceof UpdateCommand);
    const values = command.input.ExpressionAttributeValues!;
    if (values[":processing"]) {
      assert.equal(queued, 1);
      assert.equal(values[":ticket"], ticket);
      assert.match(command.input.ConditionExpression!, /queueTicket = :ticket/);
      assert.match(command.input.UpdateExpression!, /REMOVE expiresAt, queueTicket, queueRetryAt/);
      return {};
    }
    assert.match(command.input.ConditionExpression!, /#status = :uploading AND profileId = :owner AND #media = :media AND expiresAt > :now/);
    assert.doesNotMatch(command.input.UpdateExpression!, /REMOVE|PROCESSING/);
    assert.doesNotMatch(command.input.UpdateExpression!, /publicPreview/);
    assert.equal(values[":visibility"], "FOLLOWERS");
    assert.equal(values[":owner"], "creator");
    assert.equal(values[":user"], "viewer");
    assert.equal(values[":uploading"], "UPLOADING");
    if (queued || values[":media"][0].originalKey !== (reservation!.media as {originalKey: string}[])[0].originalKey) {
      throw Object.assign(new Error("reservation"), { name: "ConditionalCheckFailedException" });
    }
    assert.deepEqual(values[":media"], reservation!.media);
    ticket = values[":candidate"];
    return { Attributes: { queueTicket: ticket } };
  });
  t.mock.method(sqsClient, "send", async (command: unknown) => {
    assert.ok(command instanceof SendMessageCommand);
    assert.deepEqual(JSON.parse(command.input.MessageBody!), { postId: reservation!.postId, queueTicket: ticket });
    queued++;
    return {};
  });
  const result = await reserve(request(upload));
  const { postId, media } = JSON.parse(result.body!);
  assert.equal(reservation?.status, "UPLOADING");
  assert.equal(reservation?.userId, "viewer");
  assert.match(media[0].originalKey, /^posts\/original-v2\/creator\//);
  const policy = JSON.parse(Buffer.from(media[0].upload.fields.Policy, "base64").toString());
  assert.ok(policy.conditions.some((rule: string[]) => rule[0] === "content-length-range" && Number(rule[2]) === maxVideoBytes));
  const entry = { profileId: "creator", postId, media, visibility: "FOLLOWERS" };
  assert.equal((await finalize(request({ ...entry, visibility: "SIGNED_IN" }))).statusCode, 400);
  assert.equal((await finalize(request({ ...entry, visibility: "MEMBERS" }))).statusCode, 403);
  const changed = { ...entry, media: [{ ...media[0], originalKey: "posts/original/creator/old.mp4" }] };
  assert.equal((await finalize(request(changed))).statusCode, 409);
  const resultWithoutPreview = await finalize(request(entry));
  assert.equal(resultWithoutPreview.statusCode, 201);
  assert.doesNotMatch(resultWithoutPreview.body!, /queueTicket|queueRetryAt|userId/);
  assert.equal("publicPreview" in JSON.parse(resultWithoutPreview.body!).post, false);
  assert.equal((await finalize(request(entry))).statusCode, 409);
  assert.equal(queued, 1);
});

test("finalization stores an explicit preview only for exclusive posts", async t => {
  const { handler } = await import("./finalize-post.js");
  const payload = {
    postId: "post_0193ee1b-036f-7f97-895f-6d1279c17539", profileId: "creator", visibility: "FOLLOWERS",
    caption: "Secret details", publicPreview: " First look ",
    media: [{ position: 0, type: "IMAGE", mediaId: "id", contentType: "image/jpeg", originalKey: "key" }]
  };
  const send = t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: { userId: "viewer", profileId: "creator" } };
    assert.ok(command instanceof UpdateCommand);
    if (command.input.ExpressionAttributeValues?.[":processing"]) return {};
    assert.match(command.input.UpdateExpression!, /publicPreview = :publicPreview/);
    assert.equal(command.input.ExpressionAttributeValues?.[":publicPreview"], "First look");
    assert.equal(command.input.ExpressionAttributeValues?.[":caption"], payload.caption);
    return { Attributes: { queueTicket: "test" } };
  });
  const queued = t.mock.method(sqsClient, "send", async () => ({}));
  for (const change of [
    { visibility: "PUBLIC" }, { publicPreview: "a\nb" }, { publicPreview: "x".repeat(101) }, { publicPreview: null }
  ]) {
    assert.equal((await handler(request({ ...payload, ...change }))).statusCode, 400);
  }
  assert.equal(send.mock.callCount(), 0);
  const result = await handler(request(payload));
  assert.equal(result.statusCode, 201);
  assert.equal(JSON.parse(result.body!).post.publicPreview, "First look");
  assert.equal(queued.mock.callCount(), 1);
});

test("one shared image budget debits the maximum size of every signed upload and retries conflicts only", async t => {
  const { handler: reserve } = await import("./create-post-upload.js");
  const { handler: avatar } = await import("./create-profile-picture-upload.js");
  let attempts = 0;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    assert.ok(command instanceof TransactWriteCommand);
    const items = command.input.TransactItems!;
    const shared = items.at(-1)!.Update!;
    assert.equal(shared.Key?.PK, "UPLOAD_QUOTA#SITE");
    assert.match(shared.Key?.SK, /#IMAGE_BYTES$/);
    assert.match(shared.ConditionExpression!, /#used <= :remaining/);
    attempts++;
    if (attempts <= 2) {
      assert.equal(shared.ExpressionAttributeValues?.[":debit"], 10 * maxImageBytes);
      assert.equal(shared.ExpressionAttributeValues?.[":remaining"], 0);
      if (attempts === 1) {
        throw new TransactionCanceledException({
          $metadata: {}, message: "conflict", CancellationReasons: [{}, {}, { Code: "TransactionConflict" }]
        });
      }
      return {};
    }
    throw new TransactionCanceledException({
      $metadata: {}, message: "limit", CancellationReasons: [{}, {}, {}, { Code: "ConditionalCheckFailed" }]
    });
  });
  const result = await reserve(request({ ...upload, media: Array(10).fill(image) }));
  assert.equal(result.statusCode, 200);
  for (const grant of JSON.parse(result.body!).media) {
    const { conditions } = JSON.parse(Buffer.from(grant.upload.fields.Policy, "base64").toString());
    assert.ok(conditions.some((rule: string[]) => rule[0] === "content-length-range" && Number(rule[2]) === maxImageBytes));
  }
  assert.equal((await avatar(request(image))).statusCode, 429);
  assert.equal(attempts, 3);
});

test("zero image budget denies the first reservation even when there is no counter", () => {
  const previous = process.env.IMAGE_UPLOAD_MIB_PER_DAY;
  try {
    process.env.IMAGE_UPLOAD_MIB_PER_DAY = "0";
    const quota = uploadQuotas("creator", { type: "AVATAR", imageBytes: 1 }).at(-1)!.Update;
    assert.equal(quota.ExpressionAttributeValues[":remaining"], -1);
    assert.match(quota.ConditionExpression, /^attribute_exists/);
    assert.doesNotMatch(quota.ConditionExpression, /attribute_not_exists/);
  } finally {
    process.env.IMAGE_UPLOAD_MIB_PER_DAY = previous;
  }
});

test("avatar completion rejects expired reservations and atomically clears expiry when consumed", async t => {
  const { handler } = await import("./complete-profile-picture-upload.js");
  let queued = 0;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: { userId: "viewer", profileId: "creator" } };
    assert.ok(command instanceof UpdateCommand);
    if (command.input.ExpressionAttributeValues?.[":processing"]) {
      assert.equal(queued, 1);
      assert.match(command.input.UpdateExpression!, /REMOVE uploadExpiresAt/);
      return {};
    }
    assert.match(command.input.ConditionExpression!, /uploadExpiresAt > :now/);
    assert.match(command.input.ConditionExpression!, /attribute_not_exists\(uploadExpiresAt\) AND createdAt > :cutoff/);
    assert.doesNotMatch(command.input.UpdateExpression!, /REMOVE/);
    assert.equal(command.input.ExpressionAttributeValues?.[":user"], "viewer");
    if (command.input.Key?.PK === "PROFILE_IMAGE#expired") {
      throw Object.assign(new Error("expired"), { name: "ConditionalCheckFailedException" });
    }
    return { Attributes: { imageId: "ok", status: "UPLOADING", queueTicket: "ticket", userId: "viewer" } };
  });
  t.mock.method(sqsClient, "send", async (command: unknown) => {
    assert.ok(command instanceof SendMessageCommand);
    assert.deepEqual(JSON.parse(command.input.MessageBody!), {
      profileId: "creator", imageId: "ok", queueTicket: "ticket"
    });
    queued++;
    return {};
  });
  assert.equal((await handler(request({ imageId: "expired" }))).statusCode, 404);
  const response = await handler(request({ imageId: "ok" }));
  assert.equal(response.statusCode, 202);
  assert.equal(JSON.parse(response.body!).profilePicture.status, "PROCESSING");
  assert.doesNotMatch(response.body!, /queueTicket|queueRetryAt|userId|originalKey/);
  assert.equal(queued, 1);
});

test("suspension rejects both grant transactions and stops pending uploads before queueing", async t => {
  const { handler: reserve } = await import("./create-post-upload.js");
  const { handler: avatar } = await import("./create-profile-picture-upload.js");
  const { handler: finalize } = await import("./finalize-post.js");
  const { handler: complete } = await import("./complete-profile-picture-upload.js");
  t.mock.method(sqsClient, "send", () => assert.fail("no media job should be queued"));
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      assert.equal(command.input.ConsistentRead, true);
      return { Item: { userId: "viewer", profileId: "creator", status: "SUSPENDED" } };
    }
    assert.ok(command instanceof TransactWriteCommand);
    const check = command.input.TransactItems![1].ConditionCheck!;
    assert.equal(check.Key?.PK, "PROFILE#creator");
    assert.match(check.ConditionExpression!, /attribute_not_exists\(deletedAt\)/);
    assert.equal(check.ExpressionAttributeValues?.[":active"], "ACTIVE");
    assert.equal(check.ExpressionAttributeValues?.[":ownerUser"], "viewer");
    throw new TransactionCanceledException({
      $metadata: {}, message: "inactive", CancellationReasons: [{}, { Code: "ConditionalCheckFailed" }]
    });
  });
  const payload = {
    postId: "post_0193ee1b-036f-7f97-895f-6d1279c17539", profileId: "creator", visibility: "PUBLIC",
    media: [{ position: 0, type: "IMAGE", mediaId: "id", contentType: "image/jpeg", originalKey: "key" }]
  };
  assert.equal((await finalize(request(payload, false))).statusCode, 403);
  for (const result of [
    await reserve(request(upload)), await avatar(request(image)),
    await finalize(request(payload)), await complete(request({ imageId: "avatar" }))
  ]) {
    assert.equal(result.statusCode, 404);
    assert.equal(JSON.parse(result.body!).code, "PROFILE_NOT_FOUND");
  }
});
