import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test, { type TestContext } from "node:test";
import type { SQSEvent } from "aws-lambda";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { DeleteObjectsCommand, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { SSMClient } from "@aws-sdk/client-ssm";
import { DeleteCommand, GetCommand, TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import sharp from "sharp";
import { documentClient } from "../lib/dynamodb.js";
import { toProfileResponse } from "../lib/profiles.js";
import { s3Client } from "../lib/s3.js";

process.env.MEDIA_BUCKET_NAME = "media";
process.env.PROFILES_TABLE_NAME = "profiles";

const oldKeys = [
  "profiles/original/p/old.jpg",
  "profiles/processed/p/old.jpg",
  "profiles/processed/p/old/160.webp"
];

for (const edge of [800, 100]) {
  test(`profile photo with short edge ${edge} uses appropriately sized avatars`, async t => {
    const { handler } = await import("./process-profile-picture.js");
    const original = await sharp({
      create: { width: edge * 2, height: edge, channels: 3, background: "blue" }
    }).jpeg().toBuffer();
    const uploads = new Map<string, Buffer>();
    let deleted: (string | undefined)[] = [];
    t.mock.method(s3Client, "send", async (command: unknown) => {
      if (command instanceof GetObjectCommand) {
        return { Body: { transformToByteArray: async () => original } };
      }
      if (command instanceof DeleteObjectsCommand) {
        deleted = command.input.Delete!.Objects!.map(object => object.Key);
        return {};
      }
      assert.ok(command instanceof PutObjectCommand);
      assert.equal(command.input.ContentType, "image/webp");
      uploads.set(command.input.Key!, command.input.Body as Buffer);
      return {};
    });
    let image: Record<string, unknown> | undefined;
    t.mock.method(documentClient, "send", async (command: unknown) => {
      if (command instanceof GetCommand) {
        switch (command.input.Key!.PK) {
          case "PROFILE_IMAGE#new":
            return { Item: { profileId: "p", status: "PROCESSING", originalKey: "input" } };
          case "PROFILE#p":
            return { Item: { profileId: "p", imageId: "old" } };
          case "PROFILE_IMAGE#old":
            return { Item: {
              imageId: "old", profileId: "p", status: "READY",
              originalKey: oldKeys[0], processedKey: oldKeys[1], thumbnail: { key: oldKeys[2] }
            } };
        }
      }
      if (command instanceof DeleteCommand) return {};
      assert.ok(command instanceof TransactWriteCommand);
      const [record, profile] = command.input.TransactItems!;
      assert.match(profile.Update!.ConditionExpression!, /attribute_not_exists\(deletedAt\)/);
      assert.match(profile.Update!.ConditionExpression!, /attribute_not_exists\(userId\)/);
      assert.match(profile.Update!.ConditionExpression!, /imageId = :old_imageId/);
      assert.equal(profile.Update!.ExpressionAttributeValues![":old_imageId"], "old");
      assert.match(profile.Update!.ConditionExpression!, /attribute_not_exists\(#image\)/);
      image = profile.Update!.ExpressionAttributeValues![":image"];
      assert.deepEqual(record.Update!.ExpressionAttributeValues![":thumbnail"], image?.thumbnail);
      return {};
    });
    await handler({ Records: [{ body: JSON.stringify({ profileId: "p", imageId: "new" }) }] } as SQSEvent);
    assert.deepEqual(deleted, oldKeys);
    assert.equal(uploads.size, edge > 160 ? 2 : 1);
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    t.mock.method(SSMClient.prototype, "send", async () => ({
      Parameter: { Value: privateKey.export({ type: "pkcs8", format: "pem" }) }
    }));
    const config = {
      baseUrl: "https://cdn.test", keyPairId: "test",
      privateKeyParameterName: "test", expiresInSeconds: 60
    };
    for (const size of ["profile", "small"] as const) {
      const expected = Math.min(edge, size === "profile" ? 320 : 160);
      const avatar = (await toProfileResponse({ image }, config, size)).image!;
      assert.deepEqual([avatar.width, avatar.height], [expected, expected]);
      const key = new URL(avatar.url!).pathname.slice(1);
      const metadata = await sharp(uploads.get(key)).metadata();
      assert.deepEqual([metadata.format, metadata.width, metadata.height], ["webp", expected, expected]);
    }
    const legacy = { image: { processedKey: "old.jpg", width: 512, height: 512 } };
    const fallback = (await toProfileResponse(legacy, config, "small")).image!;
    assert.equal(new URL(fallback.url!).pathname, "/old.jpg");
    assert.equal(fallback.width, 512);
  });
}

test("a queued avatar for an inactive creator fails once before fetching media", async t => {
  const { handler } = await import("./process-profile-picture.js");
  let failed = 0;
  let calls = 0;
  t.mock.method(s3Client, "send", async () => { calls++; return {}; });
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      assert.ok(command.input.ConsistentRead);
      if (command.input.Key!.PK === "PROFILE#p") return { Item: { profileId: "p", status: "SUSPENDED" } };
      return { Item: { profileId: "p", status: failed ? "FAILED" : "PROCESSING" } };
    }
    assert.ok(command instanceof UpdateCommand);
    assert.equal(command.input.ExpressionAttributeValues?.[":failed"], "FAILED");
    assert.equal(command.input.ExpressionAttributeValues?.[":ownerProfile"], "p");
    failed++;
    return {};
  });
  const body = JSON.stringify({ profileId: "p", imageId: "new" });
  const result = await handler({ Records: [{ body }, { body }] } as SQSEvent);
  assert.deepEqual(result.batchItemFailures, []);
  assert.equal(failed, 1);
  assert.equal(calls, 0);
});

const older = "img_01931901-0001-7000-8000-000000000001";
const newer = "img_01931901-0002-7000-8000-000000000002";
const avatar = (id: string) => ({
  imageId: id,
  processedKey: `profiles/processed/p/${id}/winning/320.webp`,
  thumbnail: { key: `profiles/processed/p/${id}/winning/160.webp` }
});
const rejected = (index: number) => new TransactionCanceledException({
  $metadata: { httpStatusCode: 400 },
  message: "Concurrent publication",
  CancellationReasons: [0, 1].map(i => ({ Code: i === index ? "ConditionalCheckFailed" : "None" }))
});

async function worker(t: TestContext, imageId: string) {
  const { handler } = await import("./process-profile-picture.js");
  const original = await sharp({
    create: { width: 480, height: 480, channels: 3, background: "green" }
  }).jpeg().toBuffer();
  const state = {
    active: undefined as string | undefined,
    owner: "creator",
    onFirstWrite: undefined as (() => void) | undefined,
    transactions: [] as TransactWriteCommand[],
    failed: [] as UpdateCommand[],
    removed: [] as string[],
    uploaded: [] as string[],
    deleted: [] as string[],
    reads: 0
  };
  t.mock.method(s3Client, "send", async (command: unknown) => {
    if (command instanceof GetObjectCommand) {
      state.reads++;
      return { Body: { transformToByteArray: async () => original } };
    }
    if (command instanceof PutObjectCommand) state.uploaded.push(command.input.Key!);
    else if (command instanceof DeleteObjectsCommand) {
      state.deleted.push(...command.input.Delete!.Objects!.map(object => object.Key!));
    } else assert.fail("Unexpected media operation");
    return {};
  });
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      assert.equal(command.input.ConsistentRead, true);
      const pk = command.input.Key!.PK;
      if (pk === "PROFILE#p") return { Item: {
        profileId: "p", userId: state.owner, status: "ACTIVE",
        ...(state.active && { imageId: state.active, image: avatar(state.active) })
      } };
      if (pk === "PROFILE_IMAGE#" + imageId) return { Item: {
        profileId: "p", userId: "creator", imageId, status: "PROCESSING",
        originalKey: `profiles/original-v2/p/${imageId}.webp`
      } };
      const previous = pk.slice("PROFILE_IMAGE#".length);
      return { Item: {
        profileId: "p", status: "READY", ...avatar(previous),
        // A stale or malformed reference must not authorize deleting the new avatar.
        originalKey: state.uploaded[0]
      } };
    }
    if (command instanceof TransactWriteCommand) {
      state.transactions.push(command);
      if (state.transactions.length === 1) state.onFirstWrite?.();
      state.active = imageId;
    } else if (command instanceof UpdateCommand) state.failed.push(command);
    else if (command instanceof DeleteCommand) state.removed.push(command.input.Key!.PK);
    else assert.fail("Unexpected database operation");
    return {};
  });
  const body = JSON.stringify({ profileId: "p", imageId });
  const run = () => handler({ Records: [{ body, messageId: "job" }] } as SQSEvent);
  return { run, state };
}

test("an older avatar loses an overlapping first publication and cleans only its own variants", async t => {
  const { run, state } = await worker(t, older);
  state.onFirstWrite = () => {
    state.active = newer;
    throw rejected(1);
  };
  assert.deepEqual((await run()).batchItemFailures, []);
  const [image, profile] = state.transactions[0].input.TransactItems!;
  assert.match(image.Update!.ConditionExpression!, /userId = :uploadOwner/);
  assert.equal(image.Update!.ExpressionAttributeValues![":uploadOwner"], "creator");
  assert.match(profile.Update!.ConditionExpression!, /userId = :ownerUser/);
  assert.equal(profile.Update!.ExpressionAttributeValues![":ownerUser"], "creator");
  assert.match(profile.Update!.ConditionExpression!, /attribute_not_exists\(imageId\)/);
  assert.match(profile.Update!.ConditionExpression!, /attribute_not_exists\(#image\)/);
  assert.equal(state.active, newer);
  assert.equal(state.transactions.length, 1);
  assert.equal(state.failed.length, 1);
  assert.equal(state.failed[0].input.Key!.PK, "PROFILE_IMAGE#" + older);
  assert.equal(state.uploaded.length, 2);
  assert.deepEqual(state.deleted, state.uploaded);
  assert.deepEqual(state.removed, []);
});

test("a newer upload can rebase on an older winner without a second S3 upload", async t => {
  const { run, state } = await worker(t, newer);
  state.onFirstWrite = () => {
    state.active = older;
    throw rejected(1);
  };
  assert.deepEqual((await run()).batchItemFailures, []);
  assert.equal(state.transactions.length, 2);
  const update = state.transactions[1].input.TransactItems![1].Update!;
  assert.match(update.ConditionExpression!, /imageId = :old_imageId/);
  assert.match(update.ConditionExpression!, /#image = :old_image/);
  assert.equal(update.ExpressionAttributeValues![":old_imageId"], older);
  assert.deepEqual(update.ExpressionAttributeValues![":old_image"], avatar(older));
  assert.equal(state.active, newer);
  assert.equal(state.failed.length, 0);
  assert.equal(state.uploaded.length, 2);
  assert.deepEqual(state.deleted, [avatar(older).processedKey, avatar(older).thumbnail.key]);
  assert.deepEqual(state.removed, ["PROFILE_IMAGE#" + older]);
});

test("a delayed older job and a job for a changed owner fail before reading S3", async t => {
  const { run, state } = await worker(t, older);
  state.active = newer;
  assert.deepEqual((await run()).batchItemFailures, []);
  state.active = undefined;
  state.owner = "new-owner";
  assert.deepEqual((await run()).batchItemFailures, []);
  assert.equal(state.failed.length, 2);
  assert.equal(state.reads, 0);
  assert.equal(state.transactions.length, 0);
  assert.deepEqual(state.deleted, []);
});

test("a newer image cannot rebase onto a different owner's profile", async t => {
  const { run, state } = await worker(t, newer);
  state.onFirstWrite = () => {
    state.active = older;
    state.owner = "different-creator";
    throw rejected(1);
  };
  assert.deepEqual((await run()).batchItemFailures, []);
  assert.equal(state.transactions.length, 1);
  assert.equal(state.active, older);
  assert.equal(state.failed.length, 1);
  assert.equal(state.failed[0].input.ExpressionAttributeValues![":uploadOwner"], "creator");
  assert.deepEqual(state.deleted, state.uploaded);
  assert.deepEqual(state.removed, []);
});

test("a duplicate image delivery does not mark the winning upload failed or delete its files", async t => {
  const { run, state } = await worker(t, newer);
  state.onFirstWrite = () => {
    state.active = newer;
    throw rejected(0);
  };
  assert.deepEqual((await run()).batchItemFailures, []);
  assert.equal(state.failed.length, 0);
  assert.equal(state.transactions.length, 1);
  assert.deepEqual(state.deleted, state.uploaded);
  assert.equal(state.deleted.includes(avatar(newer).processedKey), false);
  assert.deepEqual(state.removed, []);
});

test("an ambiguous publication timeout keeps variants that may be active", async t => {
  const { run, state } = await worker(t, newer);
  state.onFirstWrite = () => { throw Object.assign(new Error("Lost response"), { name: "TimeoutError" }); };
  t.mock.method(console, "error", () => {});
  assert.deepEqual((await run()).batchItemFailures, [{ itemIdentifier: "job" }]);
  assert.equal(state.failed.length, 0);
  assert.equal(state.uploaded.length, 2);
  assert.deepEqual(state.deleted, []);
});
