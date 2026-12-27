import assert from "node:assert/strict";
import test from "node:test";
import { JobStatus } from "@aws-sdk/client-mediaconvert";
import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "../lib/dynamodb.js";
import { s3Client } from "../lib/s3.js";

Object.assign(process.env, {
  MEDIA_BUCKET_NAME: "bucket", POSTS_TABLE_NAME: "posts", PROFILES_TABLE_NAME: "profiles"
});

const { handler } = await import("./complete-post-video-processing.js");
const post = {
  postId: "post", profileId: "owner", status: "PROCESSING", media: [{ thumbnailKey: "poster" }],
  mediaConvertJobId: "job", dispatchId: "dispatch"
};
const metadata = { postId: post.postId, dispatchId: post.dispatchId, bucket: "bucket" };

function event(status: JobStatus, overrides: Partial<Parameters<typeof handler>[0]["detail"]> = {}) {
  return {
    detail: { status, jobId: post.mediaConvertJobId, userMetadata: metadata, ...overrides }
  } as Parameters<typeof handler>[0];
}

test("canceled and errored transcodes fail once, including legacy jobs without dispatch metadata", async t => {
  let current: Record<string, unknown>;
  const reasons: string[] = [];
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      assert.equal(command.input.ConsistentRead, true);
      assert.equal(command.input.Key?.PK, "POST#post");
      return { Item: current };
    }
    assert.ok(command instanceof UpdateCommand);
    assert.match(command.input.ConditionExpression!, /#status = :processing/);
    const values = command.input.ExpressionAttributeValues!;
    assert.equal(values[":processing"], "PROCESSING");
    assert.equal(values[":failed"], "FAILED");
    reasons.push(values[":failureReason"]);
    current = { ...current, status: "FAILED" };
    return {};
  });
  for (const legacy of [false, true]) {
    current = legacy ? { ...post, mediaConvertJobId: undefined, dispatchId: undefined } : post;
    const cancel = event(JobStatus.CANCELED, legacy ? { userMetadata: { postId: post.postId } } : {});
    await handler(cancel);
    await handler(cancel);
  }
  // The event can arrive before the optional job ID write.
  current = { ...post, mediaConvertJobId: undefined };
  await handler(event(JobStatus.ERROR, { errorMessage: "Unsupported input." }));
  assert.deepEqual(reasons, ["Video processing was canceled.", "Video processing was canceled.", "Unsupported input."]);
});

test("stale or foreign terminal events cannot publish, fail or recreate a post", async t => {
  let current: Record<string, unknown> | undefined = post;
  const send = t.mock.method(documentClient, "send", async (_command: unknown) => ({ Item: current }));
  const media = t.mock.method(s3Client, "send", async () => ({}));
  for (const status of [JobStatus.COMPLETE, JobStatus.CANCELED, JobStatus.ERROR]) {
    current = post;
    const count = send.mock.callCount();
    await handler(event(status, { userMetadata: { ...metadata, bucket: "elsewhere" } }));
    assert.equal(send.mock.callCount(), count);
    await handler(event(status, { jobId: "old-job" }));
    await handler(event(status, { userMetadata: { ...metadata, dispatchId: "other" } }));
    await handler(event(status, { userMetadata: { postId: post.postId } }));
    for (const value of [undefined, { ...post, status: "READY" }, { ...post, status: "DELETED" }]) {
      current = value;
      await handler(event(status));
    }
  }
  assert.equal(media.mock.callCount(), 0);
  assert.ok(send.mock.calls.every(call => call.arguments[0] instanceof GetCommand));
});

test("an already settled event is acknowledged while unexpected write failures reach Lambda retries", async t => {
  let failure: Error = Object.assign(new Error(), { name: "ConditionalCheckFailedException" });
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: post };
    throw failure;
  });
  await handler(event(JobStatus.CANCELED));
  failure = new Error("Database unavailable");
  await assert.rejects(handler(event(JobStatus.CANCELED)), failure);
});
