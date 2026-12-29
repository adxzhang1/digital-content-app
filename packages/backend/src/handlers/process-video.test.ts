import assert from "node:assert/strict";
import test from "node:test";
import type { SQSEvent } from "aws-lambda";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { CopyObjectCommand } from "@aws-sdk/client-s3";
import { CreateJobCommand, ProbeCommand } from "@aws-sdk/client-mediaconvert";
import { GetCommand, TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "../lib/dynamodb.js";
import { mediaConvertClient } from "../lib/mediaconvert.js";
import { s3Client } from "../lib/s3.js";
import { publishPost } from "../lib/publish-post.js";

Object.assign(process.env, {
  MEDIA_BUCKET_NAME: "bucket", POSTS_TABLE_NAME: "posts", PROFILES_TABLE_NAME: "profiles",
  MEDIACONVERT_ROLE_ARN: "test"
});

const post = {
  postId: "id", profileId: "creator", status: "PROCESSING", createdAt: "2026-04-11T20:30:12.123Z",
  media: [{ mediaId: "video", originalKey: "posts/original-v2/creator/id/video.mp4", type: "VIDEO", position: 0 }]
};

function queue(...ids: string[]) {
  return { Records: ids.map(messageId => ({
    messageId, body: JSON.stringify({ postId: messageId })
  })) } as SQSEvent;
}

test("probe runs on a sealed input, silent phone video rotates, and repeat delivery cannot rebill", async t => {
  const { handler } = await import("./process-post-media.js");
  const prefix = "posts/processed/creator/id/0-video";
  let submitted = 0;
  let dispatchId = "";
  let sealed = "";
  let hasAudio = false;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      assert.equal(command.input.ConsistentRead, true);
      if (command.input.TableName === "profiles") return { Item: { profileId: "creator" } };
      return { Item: { ...post, mediaConvertJobId: submitted ? "submitted" : undefined } };
    }
    if (command instanceof TransactWriteCommand) {
      const [claim, owner] = command.input.TransactItems!;
      assert.equal(owner.ConditionCheck?.Key?.PK, "PROFILE#creator");
      assert.match(owner.ConditionCheck!.ConditionExpression!, /attribute_not_exists\(deletedAt\)/);
      const values = claim.Update!.ExpressionAttributeValues!;
      assert.match(claim.Update!.ConditionExpression!, /attribute_not_exists\(dispatchId\)/);
      dispatchId = values[":dispatch"];
      assert.deepEqual(values[":media"], [{
        ...post.media[0], inputKey: sealed, height: 1920, width: 1080,
        hlsPrefix: prefix + "/hls",
        playlistKey: prefix + "/hls/master.m3u8",
        thumbnailKey: prefix + "/thumbnail.0000000.jpg",
        renditions: { "720": { Height: 720 }, "480": { Height: 480 } }
      }]);
    } else {
      assert.ok(command instanceof UpdateCommand);
      assert.equal(command.input.ExpressionAttributeValues![":jobId"], "submitted");
    }
    return {};
  });
  t.mock.method(s3Client, "send", async (command: unknown) => {
    assert.ok(command instanceof CopyObjectCommand);
    assert.equal(command.input.CopySource, "bucket/" + post.media[0].originalKey);
    sealed = command.input.Key!;
    assert.match(sealed, /^posts\/input-v2\/creator\/id\//);
    return {};
  });
  t.mock.method(mediaConvertClient, "send", async (command: unknown) => {
    if (command instanceof ProbeCommand) {
      assert.equal(command.input.InputFiles![0].FileUrl, "s3://bucket/" + sealed);
      return { ProbeResults: [{ Container: { Duration: 180, Tracks: [
        { TrackType: "video", VideoProperties: { Rotation: 90, Width: 1920, Height: 1080 } },
        ...(hasAudio ? [{ TrackType: "audio" }] : [])
      ] } }] };
    }
    assert.ok(command instanceof CreateJobCommand);
    assert.equal(command.input.Role, "test");
    assert.equal(command.input.ClientRequestToken, post.postId);
    assert.deepEqual(command.input.UserMetadata, { postId: post.postId, bucket: "bucket", dispatchId });
    assert.ok(dispatchId);
    const input = command.input.Settings!.Inputs![0];
    assert.equal(input.FileInput, "s3://bucket/" + sealed);
    assert.equal(input.VideoSelector?.Rotate, "AUTO");
    assert.equal(Boolean(input.AudioSelectors), hasAudio);
    const [hls, poster] = command.input.Settings!.OutputGroups!;
    assert.equal(hls.OutputGroupSettings?.HlsGroupSettings?.Destination, "s3://bucket/" + prefix + "/hls/master");
    assert.equal(poster.OutputGroupSettings?.FileGroupSettings?.Destination, "s3://bucket/" + prefix + "/thumbnail");
    assert.equal(poster.Outputs![0].VideoDescription?.Height, 720);
    assert.equal(hls.Outputs!.length, hasAudio ? 3 : 2);
    for (const [index, height, bitrate] of [[0, 720, 2_000_000], [1, 480, 1_200_000]]) {
      const output = hls.Outputs![index];
      assert.equal(output.NameModifier, "-" + height);
      assert.equal(output.VideoDescription?.Height, height);
      assert.equal(output.VideoDescription?.Width, undefined);
      assert.equal(output.VideoDescription?.CodecSettings?.H264Settings?.MaxBitrate, bitrate);
      assert.equal(output.OutputSettings?.HlsSettings?.AudioRenditionSets, hasAudio ? "audio" : undefined);
    }
    if (hasAudio) assert.equal(hls.Outputs![2].OutputSettings?.HlsSettings?.AudioGroupId, "audio");
    submitted++;
    return { Job: { Id: "submitted" } };
  });
  assert.deepEqual(await handler(queue("id", "id")), { batchItemFailures: [] });
  assert.equal(submitted, 1);
  submitted = 0;
  hasAudio = true;
  assert.deepEqual(await handler(queue("id")), { batchItemFailures: [] });
  assert.equal(submitted, 1);
});

const video = { TrackType: "video", VideoProperties: { Width: 1080, Height: 1920 } };
for (const [reason, container] of Object.entries({
  "overlong video": { Duration: 181, Tracks: [video] },
  "overlong audio": { Duration: 20, Tracks: [video, { TrackType: "audio", Duration: 181 }] },
  "missing duration": { Tracks: [video] },
  "oversized frame": { Duration: 20, Tracks: [{ TrackType: "video", VideoProperties: { Width: 4096, Height: 2400 } }] }
})) {
  test(`queue isolates ${reason} without starting a paid job`, async t => {
    const { handler } = await import("./process-post-media.js");
    t.mock.method(console, "error", () => {});
    let failed = 0;
    let jobs = 0;
    t.mock.method(documentClient, "send", async (command: unknown) => {
      if (command instanceof GetCommand) {
        if (command.input.TableName === "profiles") return { Item: { profileId: "creator" } };
        return command.input.Key?.PK === "POST#id" ? { Item: post } : {};
      }
      assert.ok(command instanceof UpdateCommand);
      assert.equal(command.input.ExpressionAttributeValues?.[":failed"], "FAILED");
      failed++;
      return {};
    });
    t.mock.method(s3Client, "send", async () => ({}));
    t.mock.method(mediaConvertClient, "send", async (command: unknown) => {
      if (command instanceof CreateJobCommand) jobs++;
      return { ProbeResults: [{ Container: container }] };
    });
    const batch = await handler(queue("gone", "id", "also-gone"));
    assert.deepEqual(batch.batchItemFailures, [{ itemIdentifier: "id" }]);
    assert.equal(failed, 1);
    assert.equal(jobs, 0);
  });
}

for (const stage of ["queued", "dispatch", "completion"]) {
  test(`a creator removed at video ${stage} leaves no live post or repeat billable work`, async t => {
    const { handler: submit } = await import("./process-post-media.js");
    const { handler: finish } = await import("./complete-post-video-processing.js");
    let failed = false;
    let probes = 0;
    let started = 0;
    let writes = 0;
    t.mock.method(console, "warn", () => {});
    t.mock.method(documentClient, "send", async (command: unknown) => {
      if (command instanceof GetCommand) {
        if (command.input.TableName === "profiles") {
          assert.equal(command.input.ConsistentRead, true);
          return { Item: stage === "queued" ? undefined : { profileId: "creator" } };
        }
        return { Item: {
          ...post, status: failed ? "FAILED" : "PROCESSING",
          ...(stage === "completion" && { media: [{ thumbnailKey: "poster" }], mediaConvertJobId: "job" })
        } };
      }
      if (command instanceof TransactWriteCommand) {
        const [transition, creator] = command.input.TransactItems!;
        assert.equal(creator.ConditionCheck?.TableName, "profiles");
        assert.equal(creator.ConditionCheck?.ExpressionAttributeValues?.[":ownerProfile"], post.profileId);
        assert.match(transition.Update!.ConditionExpression!, /#status = :processing/);
        throw new TransactionCanceledException({
          $metadata: {}, message: "Profile changed", CancellationReasons: [{}, { Code: "ConditionalCheckFailed" }]
        });
      }
      assert.ok(command instanceof UpdateCommand);
      assert.equal(command.input.ExpressionAttributeValues?.[":failed"], "FAILED");
      assert.equal(command.input.ExpressionAttributeValues?.[":ready"], undefined);
      failed = true;
      writes++;
      return {};
    });
    t.mock.method(s3Client, "send", async () => ({}));
    t.mock.method(mediaConvertClient, "send", async (command: unknown) => {
      if (command instanceof CreateJobCommand) started++;
      else if (command instanceof ProbeCommand) probes++;
      return { ProbeResults: [{ Container: { Duration: 20, Tracks: [
        { TrackType: "video", VideoProperties: { Width: 720, Height: 1280 } }
      ] } }] };
    });
    if (stage === "completion") {
      const event = {
        detail: { status: "COMPLETE", jobId: "job", userMetadata: { postId: post.postId } }
      } as Parameters<typeof finish>[0];
      await finish(event);
      await finish(event);
    } else {
      assert.deepEqual((await submit(queue("id", "id"))).batchItemFailures, []);
    }
    assert.equal(started, 0);
    assert.equal(probes, stage === "dispatch" ? 1 : 0);
    assert.equal(writes, 1);
  });
}

test("only newly published posts join discovery", async t => {
  const writes: UpdateCommand[] = [];
  t.mock.method(documentClient, "send", async (command: unknown) => {
    assert.ok(command instanceof TransactWriteCommand);
    const [ready, owner] = command.input.TransactItems!;
    assert.equal(owner.ConditionCheck?.Key?.PK, "PROFILE#creator");
    assert.equal(owner.ConditionCheck?.ExpressionAttributeValues?.[":active"], "ACTIVE");
    writes.push(new UpdateCommand(ready.Update!));
    return {};
  });
  await publishPost("posts", post, post.media);
  await publishPost("posts", { ...post, visibility: "FOLLOWERS" }, post.media);
  assert.doesNotMatch(writes[0].input.UpdateExpression!, /GSI2/);
  assert.match(writes[1].input.UpdateExpression!, /GSI2PK = :feedPk/);
  assert.match(writes[1].input.ExpressionAttributeValues![":feedPk"], /^FEED#[0-3]$/);
});
