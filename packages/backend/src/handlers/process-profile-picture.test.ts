import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import type { SQSEvent } from "aws-lambda";
import { DeleteObjectsCommand, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { SSMClient } from "@aws-sdk/client-ssm";
import { DeleteCommand, GetCommand, TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import sharp from "sharp";
import { documentClient } from "../lib/dynamodb.js";
import { toProfileResponse } from "../lib/profiles.js";
import { s3Client } from "../lib/s3.js";

process.env.MEDIA_BUCKET_NAME = "media";
process.env.PROFILES_TABLE_NAME = "profiles";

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
            return { Item: { originalKey: "original", processedKey: "large", thumbnail: { key: "small" } } };
        }
      }
      if (command instanceof DeleteCommand) return {};
      assert.ok(command instanceof TransactWriteCommand);
      const [record, profile] = command.input.TransactItems!;
      assert.match(profile.Update!.ConditionExpression!, /attribute_not_exists\(deletedAt\)/);
      image = profile.Update!.ExpressionAttributeValues![":image"];
      assert.deepEqual(record.Update!.ExpressionAttributeValues![":thumbnail"], image?.thumbnail);
      return {};
    });
    await handler({ Records: [{ body: JSON.stringify({ profileId: "p", imageId: "new" }) }] } as SQSEvent);
    assert.deepEqual(deleted, ["original", "large", "small"]);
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
