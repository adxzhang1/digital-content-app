import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { DeleteObjectsCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import {
  GetCommand, PutCommand, TransactWriteCommand, UpdateCommand, type GetCommandOutput
} from "@aws-sdk/lib-dynamodb";
import { documentClient } from "../lib/dynamodb.js";
import { mediaConvertClient } from "../lib/mediaconvert.js";
import { publishPost } from "../lib/publish-post.js";
import { s3Client } from "../lib/s3.js";

Object.assign(process.env, {
  POSTS_TABLE_NAME: "posts", PROFILES_TABLE_NAME: "profiles", MEDIA_BUCKET_NAME: "bucket"
});
const { handler } = await import("./delete-post.js");
const profile = { username: "creator", profileId: "creator", userId: "user" };
const key = { PK: "POST#id", SK: "METADATA" };
const published = {
  ...key, status: "READY", postId: "id", profileId: "creator", version: 4,
  createdAt: "2026-04-11T20:30:12.123Z", caption: "private text", publicPreview: "preview",
  GSI1PK: "PROFILE#creator", GSI1SK: "POST#date", GSI2PK: "FEED#3", GSI2SK: "POST#date"
};
const photo = {
  type: "IMAGE", originalKey: "posts/original-v2/creator/id/0-photo.jpg",
  processedKey: "posts/processed/images-v2/creator/id/batch/0.jpg",
  previewImage: { key: "posts/processed/images-v2/creator/id/batch/0-preview.webp" }
};
const legacyPhoto = {
  type: "IMAGE", originalKey: "posts/original/creator/id/0-photo.jpeg",
  processedKey: "posts/processed/creator/id/0-photo.jpg",
  gridPreview: { key: "posts/processed/creator/id/0-photo-preview.webp" }
};
const video = {
  type: "VIDEO", originalKey: "posts/original-v2/creator/id/0-video.mp4",
  inputKey: "posts/input-v2/creator/id/dispatch.mp4",
  hlsPrefix: "posts/processed/creator/id/0-video/hls",
  playlistKey: "posts/processed/creator/id/0-video/hls/master.m3u8",
  thumbnailKey: "posts/processed/creator/id/0-video/thumbnail.0000000.jpg"
};
const tombstone = {
  ...key, status: "DELETED", postId: published.postId, profileId: published.profileId,
  createdAt: published.createdAt, deletedAt: "2026-04-12T12:00:00.000Z", version: 5
};

function request(mode = "force", viewer: object | null = { ...profile, firebaseUid: "uid" }) {
  return handler({
    pathParameters: { username: "creator", postId: "id" },
    queryStringParameters: mode === "alias" ? { forceDelete: "true" } : { deleteMode: mode },
    requestContext: { authorizer: { lambda: viewer } }
  } as unknown as Parameters<typeof handler>[0]);
}

function conflict(index = 0) {
  return new TransactionCanceledException({
    message: "changed", $metadata: {},
    CancellationReasons: [0, 1].map(i => ({ Code: i === index ? "ConditionalCheckFailed" : "None" }))
  });
}
type Row = NonNullable<GetCommandOutput["Item"]>;

function fixture(t: TestContext) {
  const state = {
    post: { ...published, media: [photo] } as Row,
    profile: { ...profile } as Row,
    transactionError: undefined as Error | undefined,
    finalError: undefined as Error | undefined,
    releaseError: false,
    remove: async (_keys: string[]): Promise<object> => ({}),
    list: async (_prefix: string, _token?: string): Promise<object> => ({}),
    reads: [] as GetCommand[],
    writes: [] as TransactWriteCommand[],
    receipts: [] as PutCommand[],
    releases: [] as UpdateCommand[],
    storage: [] as (DeleteObjectsCommand | ListObjectsV2Command)[],
    order: [] as string[]
  };
  const convert = t.mock.method(mediaConvertClient, "send", async () => assert.fail("No job cancellation"));
  t.after(() => assert.equal(convert.mock.callCount(), 0));
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      state.reads.push(command);
      return { Item: structuredClone(command.input.TableName === "posts" ? state.post : state.profile) };
    }
    if (command instanceof TransactWriteCommand) {
      state.writes.push(command);
      const update = command.input.TransactItems![0].Update!;
      const values = update.ExpressionAttributeValues!;
      if (state.transactionError) throw state.transactionError;
      if (values[":processing"] && state.post.status !== values[":processing"]) throw conflict();
      state.order.push("withdraw");
      state.post = {
        ...state.post, status: values[":deleted"], deletedAt: values[":removedAt"],
        version: values[":next"], deletedFrom: values[":origin"], purgeLeaseUntil: values[":lease"]
      };
      for (const field of ["GSI1PK", "GSI1SK", "GSI2PK", "GSI2SK"]) delete state.post[field];
      return {};
    }
    if (command instanceof UpdateCommand) {
      state.releases.push(command);
      state.order.push("release");
      if (state.releaseError) throw new Error("busy");
      delete state.post.purgeLeaseUntil;
      return {};
    }
    assert.ok(command instanceof PutCommand);
    state.receipts.push(command);
    state.order.push("receipt");
    if (state.finalError) throw state.finalError;
    state.post = command.input.Item!;
    return {};
  });
  t.mock.method(s3Client, "send", async (command: unknown) => {
    state.order.push("storage while " + state.post.status);
    if (command instanceof ListObjectsV2Command) {
      state.storage.push(command);
      return state.list(command.input.Prefix!, command.input.ContinuationToken);
    }
    assert.ok(command instanceof DeleteObjectsCommand);
    state.storage.push(command);
    return state.remove(command.input.Delete!.Objects!.map(item => item.Key!));
  });
  return state;
}

test("requires authenticated current profile ownership and checks the target row before writing", async t => {
  const db = fixture(t);
  assert.equal((await request("force", null)).statusCode, 401);
  assert.equal(db.reads.length, 0);
  for (const viewer of [{ profileId: "wrong" }, { userId: "wrong" }]) {
    assert.equal((await request("force", { ...profile, firebaseUid: "uid", ...viewer })).statusCode, 403);
  }
  db.profile.status = "SUSPENDED";
  assert.equal((await request()).statusCode, 404);
  delete db.profile.status;
  db.post.profileId = "other";
  assert.equal((await request()).statusCode, 404);
  db.post.profileId = profile.profileId;
  db.post.postId = "other";
  assert.equal((await request()).statusCode, 404);
  assert.ok(db.reads.every(read => read.input.ConsistentRead));
  assert.deepEqual(db.order, []);
});

test("withdrawal checks both current owner and matched post, then removes both indexes exactly once", async t => {
  const db = fixture(t);
  assert.equal((await request("soft")).statusCode, 200);
  assert.equal((await request("soft")).statusCode, 200);
  assert.deepEqual(db.order, ["withdraw"]);
  const [post, owner] = db.writes[0].input.TransactItems!;
  const update = post.Update!;
  assert.deepEqual(update.Key, key);
  assert.match(update.UpdateExpression!, /SET #status = :deleted/);
  assert.match(update.UpdateExpression!, /REMOVE GSI1PK, GSI1SK, GSI2PK, GSI2SK/);
  assert.match(update.ConditionExpression!, /profileId = :profile AND postId = :post AND createdAt = :created/);
  assert.match(update.ConditionExpression!, /#status = :status AND #media = :media/);
  assert.match(update.ConditionExpression!, /#version = :version AND attribute_not_exists\(deletedAt\)/);
  const values = update.ExpressionAttributeValues!;
  assert.equal(values[":status"], "READY");
  assert.equal(values[":version"], published.version);
  assert.equal(values[":next"], published.version + 1);
  assert.deepEqual(values[":media"], [photo]);
  assert.equal(db.post.status, "DELETED");
  assert.deepEqual(owner.ConditionCheck?.Key, { PK: "PROFILE#creator", SK: "METADATA" });
  assert.match(owner.ConditionCheck!.ConditionExpression!, /attribute_not_exists\(deletedAt\)/);
  assert.match(owner.ConditionCheck!.ConditionExpression!, /userId = :ownerUser/);
  assert.equal(owner.ConditionCheck?.ExpressionAttributeValues?.[":ownerUser"], profile.userId);
  assert.equal((await request()).statusCode, 200);
  assert.deepEqual(db.order, ["withdraw", "withdraw", "storage while DELETED", "receipt"]);
});

test("rejects both delete modes during upload, processing, failure or an unproven legacy purge", async t => {
  const db = fixture(t);
  for (const mode of ["soft", "force"]) {
    for (const status of ["UPLOADING", "PROCESSING", "FAILED"]) {
      db.post = { ...published, status, media: [video], dispatchId: "job", mediaConvertJobId: "started" };
      const result = await request(mode);
      assert.equal(result.statusCode, 409);
      assert.equal(JSON.parse(result.body!).code, status === "FAILED" ? "POST_NOT_PUBLISHED" : "POST_BUSY");
    }
    for (const extra of [
      { media: [video], mediaConvertJobId: "started" }, { media: [photo], deletedFrom: "PROCESSING" },
      { media: [photo], deletedAt: undefined }, { media: [photo], GSI1PK: "PROFILE#creator" },
      { media: [photo], failedAt: published.createdAt }, { media: [photo], expiresAt: 123 },
      { media: [photo], purgedAt: published.createdAt }, { media: [photo], version: undefined }
    ]) {
      db.post = { ...tombstone, ...extra };
      assert.equal((await request(mode)).statusCode, 409);
    }
  }
  assert.deepEqual(db.order, []);
  assert.equal(db.writes.length, 0);
});

test("concurrent edit, changed ownership and unconfirmed withdrawal all stop before storage", async t => {
  const db = fixture(t);
  db.transactionError = conflict();
  assert.equal((await request()).statusCode, 409);
  db.transactionError = conflict(1);
  assert.equal((await request()).statusCode, 403);
  db.transactionError = new Error("timeout");
  assert.equal((await request()).statusCode, 503);
  assert.equal(db.post.status, "READY");
  assert.deepEqual(db.order, []);
});

test("force deletion removes legacy and current image outputs and retains only a 24-hour receipt", async t => {
  const db = fixture(t);
  db.post = { ...published, status: "HIDDEN", media: [photo, legacyPhoto] };
  delete db.post.version;
  const before = Math.floor(Date.now() / 1000);
  assert.equal((await request("alias")).statusCode, 200);
  assert.equal((await request()).statusCode, 200);
  assert.deepEqual(db.order, ["withdraw", "storage while DELETED", "receipt"]);
  const update = db.writes[0].input.TransactItems![0].Update!;
  assert.match(update.ConditionExpression!, /attribute_not_exists\(#version\)/);
  assert.equal(update.ExpressionAttributeValues![":status"], "HIDDEN");
  const removal = db.storage[0] as DeleteObjectsCommand;
  assert.deepEqual(new Set(removal.input.Delete!.Objects!.map(file => file.Key)), new Set([
    photo.originalKey, photo.processedKey, photo.previewImage.key,
    legacyPhoto.originalKey, legacyPhoto.processedKey, legacyPhoto.gridPreview.key
  ]));
  const receipt = db.receipts[0].input;
  assert.match(receipt.ConditionExpression!, /#status = :status AND #media = :media/);
  assert.match(receipt.ConditionExpression!, /#version = :version AND deletedAt = :deletedAt AND purgeLeaseUntil = :lease/);
  assert.equal(receipt.ExpressionAttributeValues![":status"], "DELETED");
  assert.equal(receipt.ExpressionAttributeValues![":priorOrigin"], "HIDDEN");
  assert.deepEqual(db.post, {
    ...tombstone, version: 1, deletedAt: db.post.deletedAt, purgedAt: db.post.purgedAt, expiresAt: db.post.expiresAt
  });
  assert.ok(Number.isFinite(Date.parse(db.post.purgedAt)));
  assert.ok(db.post.expiresAt >= before + 86400 && db.post.expiresAt <= Math.floor(Date.now() / 1000) + 86400);
});

test("partial S3 failures stay withdrawn and retry from the same tombstone, blocking stale publication", async t => {
  const db = fixture(t);
  db.remove = async () => ({ Errors: [{ Key: photo.processedKey, Code: "AccessDenied" }] });
  const first = await request();
  assert.equal(first.statusCode, 503);
  assert.equal(JSON.parse(first.body!).code, "MEDIA_DELETE_INCOMPLETE");
  assert.doesNotMatch(first.body!, /private text|processed|AccessDenied/);
  assert.deepEqual(db.order, ["withdraw", "storage while DELETED", "release"]);
  const { deletedAt } = db.post;
  assert.equal(db.post.status, "DELETED");
  assert.deepEqual(db.post.media, [photo]);
  assert.equal(db.post.purgeLeaseUntil, undefined);
  assert.match(db.releases[0].input.ConditionExpression!, /purgeLeaseUntil = :lease/);
  assert.equal(await publishPost("posts", published, [photo]), false);
  assert.match(db.writes[1].input.TransactItems![0].Update!.ConditionExpression!, /#status = :processing/);
  db.remove = async () => ({});
  assert.equal((await request()).statusCode, 200);
  assert.equal(db.post.status, "DELETED");
  assert.equal(db.post.deletedAt, deletedAt);
  assert.equal(db.post.media, undefined);
  assert.equal(db.post.GSI2PK, undefined);
  assert.equal(db.storage.length, 2);
});

test("published video purge scopes HLS listing, observes pagination and cleans temporary inputs", async t => {
  const db = fixture(t);
  db.post = { ...published, mediaConvertJobId: "complete", media: [video] };
  const files = new Set<string>();
  db.list = async (prefix, token) => token
    ? { Contents: [{ Key: video.playlistKey }] }
    : {
        IsTruncated: true, NextContinuationToken: "more",
        Contents: Array.from({ length: 1000 }, (_, i) => ({ Key: prefix + i + ".ts" }))
      };
  db.remove = async keys => {
    assert.ok(keys.length <= 1000);
    keys.forEach(key => files.add(key));
    return {};
  };
  assert.equal((await request()).statusCode, 200);
  const lists = db.storage.filter(entry => entry instanceof ListObjectsV2Command);
  assert.deepEqual(lists.map(call => call.input.ContinuationToken), [undefined, "more"]);
  assert.ok(lists.every(call => call.input.Prefix === video.hlsPrefix + "/"));
  assert.equal(files.size, 1004);
  for (const file of [video.originalKey, video.inputKey, video.thumbnailKey, video.playlistKey]) assert.ok(files.has(file));
  assert.equal(db.order[0], "withdraw");
  assert.equal(db.order.at(-1), "receipt");
});

test("an overlapping purge cannot start a second operation, including after an interrupted release", async t => {
  const db = fixture(t);
  const overlapping: number[] = [];
  db.remove = async () => {
    overlapping.push((await request()).statusCode!);
    throw new Error("Storage unavailable");
  };
  db.releaseError = true;
  const warning = t.mock.method(console, "warn", () => {});
  assert.equal((await request()).statusCode, 503);
  assert.deepEqual(overlapping, [409]);
  assert.equal(warning.mock.callCount(), 1);
  assert.equal((await request("soft")).statusCode, 409);
  const waiting = await request();
  assert.equal(waiting.statusCode, 409);
  assert.equal(JSON.parse(waiting.body!).code, "PURGE_IN_PROGRESS");
  assert.equal(db.storage.length, 1);
  const update = db.writes[0].input.TransactItems![0].Update!;
  assert.match(update.ConditionExpression!, /attribute_not_exists\(purgeLeaseUntil\) OR purgeLeaseUntil <= :seconds/);
  assert.equal(update.ExpressionAttributeValues![":lease"] - update.ExpressionAttributeValues![":seconds"], 60);
  db.post.purgeLeaseUntil = Math.floor(Date.now() / 1000) - 1;
  db.remove = async () => ({});
  assert.equal((await request()).statusCode, 200);
  assert.equal(db.post.version, published.version + 2);
});

test("a failed or conflicting receipt write never overwrites intervening changes", async t => {
  const db = fixture(t);
  db.finalError = new Error("Final write timed out");
  assert.equal((await request()).statusCode, 503);
  assert.equal(db.post.status, "DELETED");
  assert.deepEqual(db.post.media, [photo]);
  assert.equal(db.post.purgeLeaseUntil, undefined);

  db.finalError = Object.assign(new Error("changed"), { name: "ConditionalCheckFailedException" });
  assert.equal((await request()).statusCode, 409);
  assert.equal(db.post.purgedAt, undefined);
  assert.equal(db.releases.length, 1);
  assert.deepEqual(db.order, [
    "withdraw", "storage while DELETED", "receipt", "release", "withdraw", "storage while DELETED", "receipt"
  ]);
});

test("legacy soft deletions with published images or completed video previews can be purged safely", async t => {
  const db = fixture(t);
  for (const media of [[legacyPhoto], [{ ...video, gridPreview: { key: legacyPhoto.gridPreview.key } }]]) {
    db.post = { ...tombstone, media };
    assert.equal((await request()).statusCode, 200);
    assert.equal(db.post.deletedAt, tombstone.deletedAt);
    assert.ok(db.post.purgedAt);
  }
  assert.equal(db.receipts.length, 2);
});

test("unsafe paths in legacy metadata are never sent to S3, even after partial cleanup", async t => {
  const db = fixture(t);
  for (const media of [
    { ...legacyPhoto, originalKey: "posts/original/someone/id/file.jpg" },
    { ...legacyPhoto, processedKey: "posts/processed/creator/id/../other/file.jpg" },
    { ...legacyPhoto, processedKey: "posts/processed/creator/id2/photo.jpg" },
    { ...video, hlsPrefix: "posts/processed/creator/other/hls" }
  ]) {
    db.post = { ...published, media: [photo, media] };
    const response = await request();
    assert.equal(response.statusCode, 503);
    assert.equal(db.post.status, "DELETED");
    assert.ok(db.post.media);
  }
  assert.deepEqual(db.storage, []);
  assert.deepEqual(db.receipts, []);
});

test("an incomplete or out-of-scope HLS listing is never accepted as a successful purge", async t => {
  const db = fixture(t);
  db.post = { ...published, media: [video] };
  for (const listing of [{ IsTruncated: true }, { Contents: [{ Key: video.hlsPrefix + "-sibling/0.ts" }] }]) {
    db.list = async () => listing;
    assert.equal((await request()).statusCode, 503);
    assert.equal(db.post.status, "DELETED");
    assert.ok(db.post.media);
  }
  assert.equal(db.storage.length, 2);
  assert.ok(db.storage.every(command => command instanceof ListObjectsV2Command));
  assert.deepEqual(db.receipts, []);
});
