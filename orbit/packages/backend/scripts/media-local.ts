// Run via media-local.mjs. Only the application DynamoDB client talks to a
// socket. The media clients below have no network fallback.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { devNull } from "node:os";
import { after, afterEach, before, mock, test } from "node:test";
import type { APIGatewayProxyEventV2, SQSEvent } from "aws-lambda";
import { CreateTableCommand, DeleteTableCommand } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { DeleteObjectsCommand, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { SendMessageCommand } from "@aws-sdk/client-sqs";
import { SSMClient } from "@aws-sdk/client-ssm";
import sharp from "sharp";
import { v7 as uuid } from "uuid";
import { feedIndexKeys } from "../src/lib/feed-index.js";

assert.equal(process.argv.length, 2);
const endpoint = "http://127.0.0.1:18128";
const prefix = "MediaLocal-" + randomUUID();
const posts = prefix + "-Posts";
const profiles = prefix + "-Profiles";
const bucket = "media-local";
for (const key of Object.keys(process.env)) {
  if (/^AWS_|^(https?|all)_proxy$/i.test(key)) delete process.env[key];
}
Object.assign(process.env, {
  AWS_ACCESS_KEY_ID: "LocalOnly", AWS_SECRET_ACCESS_KEY: "local-placeholder",
  AWS_EC2_METADATA_DISABLED: "true", AWS_MAX_ATTEMPTS: "1", AWS_REGION: "us-east-1",
  AWS_CONFIG_FILE: devNull, AWS_SHARED_CREDENTIALS_FILE: devNull,
  AWS_ENDPOINT_URL: endpoint, AWS_ENDPOINT_URL_DYNAMODB: endpoint,
  POSTS_TABLE_NAME: posts, PROFILES_TABLE_NAME: profiles, MEDIA_BUCKET_NAME: bucket,
  POST_PROCESSING_QUEUE_URL: endpoint + "/post", PROFILE_PICTURE_PROCESSING_QUEUE_URL: endpoint + "/avatar",
  MEDIA_BASE_URL: endpoint, MEDIA_SIGNING_KEY_PAIR_ID: "local", MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME: "local",
  MEDIACONVERT_ROLE_ARN: "local"
});

const { documentClient: db } = await import("../src/lib/dynamodb.js");
const { s3Client } = await import("../src/lib/s3.js");
const { sqsClient } = await import("../src/lib/sqs.js");
const { mediaConvertClient } = await import("../src/lib/mediaconvert.js");
const { handler: deletePost } = await import("../src/handlers/delete-post.js");
const { handler: finalize } = await import("../src/handlers/finalize-post.js");
const { handler: completePicture } = await import("../src/handlers/complete-profile-picture-upload.js");
const { handler: processPost } = await import("../src/handlers/process-post-media.js");
const { handler: processPicture } = await import("../src/handlers/process-profile-picture.js");

type Stub = (command: unknown) => Promise<unknown>;
let s3: Stub | undefined;
let sqs: Stub | undefined;
let beforeTransaction: (() => Promise<void>) | undefined;
const unexpected: string[] = [];
function blocked(service: string): never {
  unexpected.push(service);
  throw new Error("Unexpected " + service + " operation.");
}
mock.method(s3Client, "send", async (command: unknown) => s3 ? s3(command) : blocked("S3"));
mock.method(sqsClient, "send", async (command: unknown) => sqs ? sqs(command) : blocked("SQS"));
mock.method(mediaConvertClient, "send", async () => blocked("MediaConvert"));
mock.method(SSMClient.prototype, "send", async () => blocked("SSM"));
db.middlewareStack.add(next => async args => {
  const request = args.request as {
    protocol: string; hostname: string; port: number; path: string; headers: Record<string, string>;
  };
  if (request.protocol !== "http:" || request.hostname !== "127.0.0.1" ||
      request.port !== 18128 || request.path !== "/") blocked("non-local database");
  if (request.headers["x-amz-target"]?.endsWith(".TransactWriteItems")) {
    const intervene = beforeTransaction;
    beforeTransaction = undefined;
    await intervene?.();
  }
  try {
    return await next(args);
  } catch (error) {
    if (error instanceof Error && !["ConditionalCheckFailedException", "TransactionCanceledException"].includes(error.name)) {
      unexpected.push(error.name + " " + error.message);
    }
    throw error;
  }
}, { step: "finalizeRequest", name: "mediaLocalOnly" });

const created: string[] = [];
async function createTable(TableName: string, indexes: string[]) {
  const keys = (name: string) => [
    { AttributeName: name + "PK", KeyType: "HASH" as const },
    { AttributeName: name + "SK", KeyType: "RANGE" as const }
  ];
  await db.send(new CreateTableCommand({
    TableName, BillingMode: "PAY_PER_REQUEST",
    AttributeDefinitions: ["", ...indexes].flatMap(keys).map(({ AttributeName }) => ({
      AttributeName, AttributeType: "S"
    })),
    KeySchema: keys(""),
    GlobalSecondaryIndexes: indexes.length ? indexes.map(IndexName => ({
      IndexName, KeySchema: keys(IndexName),
      Projection: { ProjectionType: IndexName === "GSI1" ? "ALL" : "KEYS_ONLY" }
    })) : undefined
  }));
  created.push(TableName);
}
async function put(TableName: string, Item: Record<string, unknown>) {
  await db.send(new PutCommand({ TableName, Item }));
}
async function read(TableName: string, PK: string) {
  const { Item } = await db.send(new GetCommand({ TableName, Key: { PK, SK: "METADATA" }, ConsistentRead: true }));
  assert.ok(Item, "Missing " + PK);
  return Item;
}
const now = () => Math.floor(Date.now() / 1000);
const actor = (name: string) => ({
  firebaseUid: "uid-" + name, profileId: "p_" + name, userId: "u_" + name, emailVerified: true
});
const owner = actor("creator");
const other = actor("other");
const profile = {
  PK: "PROFILE#" + owner.profileId, SK: "METADATA", profileId: owner.profileId, userId: owner.userId,
  username: "creator", status: "ACTIVE"
};
function request(user = owner, body?: object) {
  return {
    requestContext: { authorizer: { lambda: user } },
    body: body && JSON.stringify(body)
  } as unknown as APIGatewayProxyEventV2;
}

before(async () => {
  await createTable(posts, ["GSI1", "GSI2"]);
  await createTable(profiles, []);
  await put(profiles, profile);
  await put(profiles, { ...profile, PK: "USERNAME#creator" });
});
afterEach(() => {
  s3 = sqs = beforeTransaction = undefined;
  assert.deepEqual(unexpected.splice(0), []);
});
after(async () => {
  try {
    for (const TableName of created) await db.send(new DeleteTableCommand({ TableName }));
  } finally {
    mock.restoreAll();
    db.destroy();
  }
});

function publishedPost() {
  const postId = "post_" + randomUUID();
  const { profileId } = owner;
  const createdAt = new Date().toISOString();
  const post = { postId, profileId, visibility: "PUBLIC", createdAt };
  const path = profileId + "/" + postId;
  return {
    ...post, PK: "POST#" + postId, SK: "METADATA", status: "READY", version: 2, caption: "Synthetic",
    media: [{
      type: "IMAGE", originalKey: "posts/original-v2/" + path + "/0-image.jpg",
      processedKey: "posts/processed/images-v2/" + path + "/attempt/0.jpg"
    }],
    GSI1PK: "PROFILE#" + profileId, GSI1SK: "POST#" + createdAt + "#" + postId, ...feedIndexKeys(post)!
  };
}
async function assertIndexed(post: ReturnType<typeof publishedPost>, visible: boolean) {
  for (const index of ["GSI1", "GSI2"] as const) {
    const page = await db.send(new QueryCommand({
      TableName: posts, IndexName: index,
      KeyConditionExpression: index + "PK = :pk AND " + index + "SK = :sk",
      ExpressionAttributeValues: { ":pk": post[`${index}PK`], ":sk": post[`${index}SK`] }
    }));
    assert.equal(page.Count, Number(visible), index);
  }
}
function remove(postId: string, user = owner, force = true) {
  return deletePost({
    ...request(user), pathParameters: { username: "creator", postId },
    queryStringParameters: force ? { deleteMode: "force" } : {}
  });
}

test("a foreign owner or unfinished upload cannot start deletion", async () => {
  const post = publishedPost();
  await put(posts, post);
  assert.equal((await remove(post.postId, other)).statusCode, 403);
  assert.equal((await remove(post.postId, { ...owner, userId: other.userId })).statusCode, 403);
  assert.deepEqual(await read(posts, post.PK), post);
  await put(posts, { ...post, profileId: other.profileId });
  assert.equal((await remove(post.postId)).statusCode, 404);
  for (const status of ["UPLOADING", "PROCESSING", "FAILED"]) {
    const pending = { ...post, status, mediaConvertJobId: "local-job" };
    await put(posts, pending);
    const response = await remove(post.postId);
    assert.equal(response.statusCode, 409);
    assert.equal(JSON.parse(response.body!).code, status === "FAILED" ? "POST_NOT_PUBLISHED" : "POST_BUSY");
    assert.deepEqual(await read(posts, post.PK), pending);
  }
});

test("ownership changes after the final read roll back withdrawal from both indexes", async () => {
  const post = publishedPost();
  await put(posts, post);
  beforeTransaction = () => put(profiles, { ...profile, userId: other.userId });
  try {
    assert.equal((await remove(post.postId)).statusCode, 403);
    assert.deepEqual(await read(posts, post.PK), post);
    await assertIndexed(post, true);
  } finally {
    await put(profiles, profile);
  }
});

test("partial S3 deletion stays hidden, an owner can retry and duplicates use the receipt", async () => {
  const post = publishedPost();
  await put(posts, post);
  await assertIndexed(post, true);
  let attempts = 0;
  const image = post.media[0];
  const remaining = new Set([image.originalKey, image.processedKey]);
  s3 = async command => {
    assert.ok(command instanceof DeleteObjectsCommand);
    assert.equal(command.input.Bucket, bucket);
    const keys = command.input.Delete!.Objects!.map(obj => obj.Key!);
    assert.deepEqual(new Set(keys), new Set([image.originalKey, image.processedKey]));
    const claim = await read(posts, post.PK);
    assert.equal(claim.status, "DELETED");
    assert.ok(claim.purgeLeaseUntil > now());
    await assertIndexed(post, false);
    attempts++;
    if (attempts === 1) {
      const duplicate = await remove(post.postId);
      assert.equal(duplicate.statusCode, 409);
      assert.equal(JSON.parse(duplicate.body!).code, "PURGE_IN_PROGRESS");
      remaining.delete(image.originalKey);
      return { Errors: [{ Key: image.processedKey, Code: "InternalError" }] };
    }
    for (const key of keys) remaining.delete(key);
    return {};
  };
  const failed = await remove(post.postId);
  assert.equal(failed.statusCode, 503);
  assert.equal(JSON.parse(failed.body!).code, "MEDIA_DELETE_INCOMPLETE");
  const retry = await read(posts, post.PK);
  assert.equal(retry.status, "DELETED");
  assert.equal(retry.purgeLeaseUntil, undefined);
  assert.deepEqual(retry.media, post.media);
  assert.equal(retry.expiresAt, undefined);
  assert.equal(remaining.size, 1);
  const start = now();
  assert.equal((await remove(post.postId)).statusCode, 200);
  assert.equal(remaining.size, 0);
  const receipt = await read(posts, post.PK);
  assert.equal(receipt.status, "DELETED");
  assert.equal(receipt.deletedAt, retry.deletedAt);
  assert.ok(Number.isFinite(Date.parse(receipt.purgedAt)));
  assert.ok(receipt.expiresAt >= start + 86400 && receipt.expiresAt <= now() + 86400);
  for (const name of ["media", "caption", "purgeLeaseUntil", "GSI1PK", "GSI1SK", "GSI2PK", "GSI2SK"]) {
    assert.equal(receipt[name], undefined, name);
  }
  assert.equal((await remove(post.postId)).statusCode, 200);
  assert.equal((await remove(post.postId, other)).statusCode, 403);
  assert.deepEqual(await read(posts, post.PK), receipt);
  assert.equal(attempts, 2);
});

test("soft deletion of a legacy post can resume a later interrupted purge", async () => {
  const post = publishedPost();
  await put(posts, { ...post, version: undefined });
  assert.equal((await remove(post.postId, owner, false)).statusCode, 200);
  const hidden = await read(posts, post.PK);
  assert.equal(hidden.status, "DELETED");
  assert.equal(hidden.version, 1);
  assert.deepEqual(hidden.media, post.media);
  await assertIndexed(post, false);
  await put(posts, { ...hidden, purgeLeaseUntil: now() - 1 });
  let count = 0;
  s3 = async command => {
    assert.ok(command instanceof DeleteObjectsCommand);
    count++;
    return {};
  };
  assert.equal((await remove(post.postId)).statusCode, 200);
  assert.equal(count, 1);
  assert.equal((await read(posts, post.PK)).media, undefined);
});

type Kind = "post" | "avatar";
async function reservation(kind: Kind) {
  const post = kind === "post";
  const submit = post ? finalize : completePicture;
  const worker = post ? processPost : processPicture;
  const table = post ? posts : profiles;
  const ttl = post ? "expiresAt" : "uploadExpiresAt";
  const expires = now() + 3600;
  const { profileId, userId } = owner;
  const postId = "post_" + uuid();
  const imageId = "img_" + uuid();
  const mediaId = "m_" + uuid();
  const contentType = "image/png";
  const originalKey = post ? `posts/original-v2/${profileId}/${postId}/0-${mediaId}.png` :
    `profiles/original-v2/${profileId}/${imageId}.png`;
  const media = [{ type: "IMAGE", contentType, originalKey, position: 0, mediaId }];
  const job = post ? { postId } : { imageId, profileId };
  const PK = post ? "POST#" + postId : "PROFILE_IMAGE#" + imageId;
  const createdAt = new Date().toISOString();
  const body = post
    ? { postId, profileId, visibility: "FOLLOWERS", caption: "Members of the studio", publicPreview: "Preview", media }
    : { imageId };
  await put(profiles, profile);
  await put(table, {
    PK, SK: "METADATA", status: "UPLOADING", [ttl]: expires, profileId, userId,
    ...(post ? { postId, media } : { imageId, contentType, originalKey, createdAt, updatedAt: createdAt })
  });
  return {
    PK, table, ttl, expires, job, originalKey, success: post ? 201 : 202, conflict: post ? 409 : 404,
    read: () => read(table, PK),
    submit: (overrides?: object) => submit(request(owner, { ...body, ...overrides })),
    deliver: (payload: object) => worker({
      Records: [{ messageId: randomUUID(), body: JSON.stringify(payload) }]
    } as SQSEvent)
  };
}

type Upload = Awaited<ReturnType<typeof reservation>>;

// Model a lost SendMessage response. The same state is possible when a
// producer exits before confirming an accepted message in DynamoDB.
async function interrupt(kind: Kind, upload: Upload) {
  const messages: Record<string, string>[] = [];
  sqs = async command => {
    assert.ok(command instanceof SendMessageCommand);
    assert.equal(command.input.QueueUrl, endpoint + "/" + kind);
    messages.push(JSON.parse(command.input.MessageBody!));
    if (messages.length === 1) throw new Error("Lost acknowledgment.");
    return {};
  };
  const response = await upload.submit();
  assert.equal(response.statusCode, 503);
  assert.equal(JSON.parse(response.body!).code, "QUEUE_UNAVAILABLE");
  const staged = await upload.read();
  assert.equal(staged.status, "UPLOADING");
  assert.equal(staged[upload.ttl], upload.expires);
  assert.ok(staged.queueRetryAt > now());
  assert.ok(typeof staged.queueTicket === "string" && staged.queueTicket);
  assert.deepEqual(messages, [{ ...upload.job, queueTicket: staged.queueTicket }]);
  return { messages, staged };
}

function assertConfirmed(row: Record<string, unknown>, upload: Upload, status: string) {
  assert.equal(row.status, status);
  for (const key of [upload.ttl, "queueTicket", "queueRetryAt"]) assert.equal(row[key], undefined, key);
}

async function imageStore(upload: Upload, expectRollback = false) {
  const input = await sharp({
    create: { width: 32, height: 24, channels: 3, background: "#663399" }
  }).png().toBuffer();
  const outputs = new Set<string>();
  let reads = 0;
  let discarded = 0;
  s3 = async command => {
    if (command instanceof GetObjectCommand) {
      // Promotion must commit before the worker touches storage.
      assertConfirmed(await upload.read(), upload, "PROCESSING");
      assert.equal(command.input.Bucket, bucket);
      assert.equal(command.input.Key, upload.originalKey);
      reads++;
      return { Body: { transformToByteArray: async () => input } };
    }
    if (command instanceof DeleteObjectsCommand) {
      assert.equal(command.input.Bucket, bucket);
      for (const { Key } of command.input.Delete!.Objects!) {
        assert.ok(outputs.delete(Key!), "Discard only this worker's outputs");
        discarded++;
      }
      return {};
    }
    assert.ok(command instanceof PutObjectCommand);
    assert.equal(command.input.Bucket, bucket);
    assert.ok(Buffer.isBuffer(command.input.Body) && command.input.Body.length > 0);
    outputs.add(command.input.Key!);
    return {};
  };
  return async () => {
    const row = await upload.read();
    assert.equal(reads, 1);
    if (expectRollback) {
      assertConfirmed(row, upload, "FAILED");
      assert.equal(row.GSI1PK, undefined);
      assert.equal(row.GSI2PK, undefined);
      assert.equal((await read(profiles, profile.PK)).imageId, undefined);
      assert.ok(discarded > 0);
      assert.equal(outputs.size, 0);
      return;
    }
    assertConfirmed(row, upload, "READY");
    assert.equal(discarded, 0);
    if (upload.table === posts) {
      assert.ok(outputs.has(row.media[0].processedKey));
      assert.equal(row.GSI1PK, profile.PK);
      assert.ok(row.GSI2PK.startsWith("FEED#"));
      assert.equal(row.publicPreview, "Preview");
    } else {
      assert.ok(outputs.has(row.processedKey));
      assert.equal((await read(profiles, profile.PK)).imageId, row.imageId);
    }
  };
}

for (const kind of ["post", "avatar"] as const) {
  test(kind + " staging throttles repeats and concurrent retries send only one identical ticket", async () => {
    const upload = await reservation(kind);
    const { messages, staged } = await interrupt(kind, upload);
    const fast = await upload.submit();
    assert.equal(fast.statusCode, 429);
    assert.equal(JSON.parse(fast.body!).code, "QUEUE_RETRY_LATER");
    assert.deepEqual(await upload.read(), staged);
    // Move the retry deadline back without sleeping or changing the clock.
    await put(upload.table, { ...staged, queueRetryAt: now() - 1 });
    if (kind === "post") {
      for (const change of [
        { caption: "changed" }, { publicPreview: undefined }, { visibility: "PUBLIC", publicPreview: undefined },
        { media: [{ ...staged.media[0], originalKey: "another.png" }] }
      ]) assert.equal((await upload.submit(change)).statusCode, 409);
    }
    assert.equal(messages.length, 1);
    const race = await Promise.all([upload.submit(), upload.submit()]);
    assert.equal(race.filter(response => response.statusCode === upload.success).length, 1);
    assert.ok(race.some(response => response.statusCode === 429 || response.statusCode === upload.conflict));
    const confirmed = await upload.read();
    assertConfirmed(confirmed, upload, "PROCESSING");
    assert.equal(confirmed.createdAt, staged.createdAt);
    assert.equal((await upload.submit()).statusCode, upload.conflict);
    assert.equal(messages.length, 2);
    assert.deepEqual(messages[0], messages[1]);
  });

  test(kind + " expired retries and a later delivery after TTL deletion cannot recreate work", async () => {
    const upload = await reservation(kind);
    const { messages, staged } = await interrupt(kind, upload);
    await put(upload.table, { ...staged, queueRetryAt: now() - 2, [upload.ttl]: now() - 1 });
    assert.equal((await upload.submit()).statusCode, upload.conflict);
    assert.equal(messages.length, 1);
    const key = { TableName: upload.table, Key: { PK: upload.PK, SK: "METADATA" } };
    await db.send(new DeleteCommand(key));
    assert.deepEqual(await upload.deliver(messages[0]), { batchItemFailures: [] });
    assert.equal((await db.send(new GetCommand({ ...key, ConsistentRead: true }))).Item, undefined);
  });

  test(kind + " worker recovers an ambiguous send only with the original ticket", async () => {
    const upload = await reservation(kind);
    const { messages, staged } = await interrupt(kind, upload);
    for (const invalid of [upload.job, { ...upload.job, queueTicket: randomUUID() }]) {
      assert.deepEqual(await upload.deliver(invalid), { batchItemFailures: [] });
      assert.deepEqual(await upload.read(), staged);
    }
    // A valid, already sent message can be delayed past the reservation
    // deadline. If TTL has actually removed the row, the previous test applies.
    await put(upload.table, { ...staged, [upload.ttl]: now() - 1 });
    const verify = await imageStore(upload);
    assert.deepEqual(await upload.deliver(messages[0]), { batchItemFailures: [] });
    assert.deepEqual(await upload.deliver(messages[0]), { batchItemFailures: [] });
    await verify();
  });

  test(kind + " published before SendMessage returns survives producer confirmation", async () => {
    const upload = await reservation(kind);
    const verify = await imageStore(upload);
    sqs = async command => {
      assert.ok(command instanceof SendMessageCommand);
      const body = JSON.parse(command.input.MessageBody!);
      assert.deepEqual(await upload.deliver(body), { batchItemFailures: [] });
      return {};
    };
    const result = await upload.submit();
    assert.equal(result.statusCode, upload.success);
    assert.doesNotMatch(result.body!, /queueTicket|queueRetryAt/);
    await verify();
  });

  test(kind + " owner change at publication rejects the transaction and cleans up outputs", async () => {
    const upload = await reservation(kind);
    const { messages } = await interrupt(kind, upload);
    const verify = await imageStore(upload, true);
    beforeTransaction = () => put(profiles, { ...profile, userId: other.userId });
    assert.deepEqual(await upload.deliver(messages[0]), { batchItemFailures: [] });
    await verify();
  });

  test(kind + " previously confirmed jobs can still publish without a ticket or owner field", async () => {
    const upload = await reservation(kind);
    const legacy = await upload.read();
    await put(upload.table, {
      ...legacy, status: "PROCESSING", [upload.ttl]: undefined, userId: undefined,
      ...(kind === "post" && {
        createdAt: new Date().toISOString(), visibility: "FOLLOWERS", publicPreview: "Preview"
      })
    });
    const verify = await imageStore(upload);
    assert.deepEqual(await upload.deliver(upload.job), { batchItemFailures: [] });
    await verify();
  });
}
