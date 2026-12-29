import assert from "node:assert/strict";
import test from "node:test";
import type { SQSEvent } from "aws-lambda";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { DeleteObjectsCommand, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { GetCommand, TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { maxImageBytes } from "@digital-content/core/media";
import sharp from "sharp";
import { documentClient } from "../lib/dynamodb.js";
import { s3Client } from "../lib/s3.js";

Object.assign(process.env, {
  MEDIA_BUCKET_NAME: "media", POSTS_TABLE_NAME: "posts", PROFILES_TABLE_NAME: "profiles", MEDIACONVERT_ROLE_ARN: "test"
});

const post = {
  postId: "post", profileId: "creator", status: "PROCESSING", visibility: "FOLLOWERS",
  createdAt: "2026-05-01T00:00:00.000Z",
  media: [0, 1].map(position => ({
    position, type: "IMAGE", mediaId: `photo_${position}`, originalKey: `posts/original-v2/${position}`
  }))
};
const batch = { Records: [{ messageId: "job", body: '{"postId":"post"}' }] } as SQSEvent;

for (const failure of ["malformed photo", "oversized photo", "partial PUT", "ambiguous commit", "suspension"] as const) {
  test(`album failure during ${failure} never deletes originals or potentially live media`, async t => {
    const { handler } = await import("./process-post-media.js");
    const photo = await sharp({
      create: { width: 12, height: 16, channels: 3, background: "teal" }
    }).jpeg().toBuffer();
    const writes: string[] = [];
    const deleted: string[] = [];
    let originals = 0;
    let buffered = 0;
    let published = 0;
    let failed = 0;
    t.mock.method(console, "error", () => {});
    t.mock.method(documentClient, "send", async (command: unknown) => {
      if (command instanceof GetCommand) {
        return { Item: command.input.TableName === "profiles" ? { profileId: "creator" } : post };
      }
      if (command instanceof TransactWriteCommand) {
        published++;
        if (failure === "suspension") {
          const [ready, creator] = command.input.TransactItems!;
          assert.equal(ready.Update?.ExpressionAttributeValues?.[":ownerProfile"], post.profileId);
          assert.equal(creator.ConditionCheck?.Key?.PK, "PROFILE#creator");
          throw new TransactionCanceledException({
            $metadata: {}, message: "Profile changed", CancellationReasons: [{}, { Code: "ConditionalCheckFailed" }]
          });
        }
        throw Object.assign(new Error("Lost response"), { name: "TimeoutError" });
      }
      assert.ok(command instanceof UpdateCommand);
      assert.equal(command.input.ExpressionAttributeValues?.[":failed"], "FAILED");
      failed++;
      return {};
    });
    t.mock.method(s3Client, "send", async (command: unknown) => {
      if (command instanceof GetObjectCommand) {
        originals++;
        const broken = failure === "malformed photo" && originals === 2;
        const oversized = failure === "oversized photo" && originals === 2;
        return {
          ContentLength: oversized ? maxImageBytes + 1 : photo.length,
          Body: { transformToByteArray: async () => {
            buffered++;
            return broken ? Buffer.from("invalid") : photo;
          } }
        };
      }
      if (command instanceof DeleteObjectsCommand) {
        deleted.push(...command.input.Delete!.Objects!.map(item => item.Key!));
        return {};
      }
      assert.ok(command instanceof PutObjectCommand);
      assert.equal(originals, 2);
      assert.match(command.input.Key!, /^posts\/processed\/images-v2\/creator\/post\/[a-f0-9-]+\//);
      writes.push(command.input.Key!);
      if (failure === "partial PUT" && writes.length === 2) throw new Error("Not stored");
      return {};
    });

    const result = await handler(batch);
    assert.deepEqual(result.batchItemFailures, failure === "suspension" ? [] : [{ itemIdentifier: "job" }]);
    assert.equal(originals, 2);
    assert.equal(buffered, failure === "oversized photo" ? 1 : 2);
    assert.equal(published, failure === "ambiguous commit" || failure === "suspension" ? 1 : 0);
    assert.equal(failed, failure === "ambiguous commit" ? 0 : 1);
    const invalidImage = failure === "malformed photo" || failure === "oversized photo";
    assert.equal(writes.length, invalidImage ? 0 : failure === "partial PUT" ? 2 : 3);
    assert.deepEqual(deleted, failure === "partial PUT" || failure === "suspension" ? writes : []);
  });
}
