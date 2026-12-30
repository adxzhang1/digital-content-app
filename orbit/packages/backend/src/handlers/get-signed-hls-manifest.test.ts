import assert from "node:assert/strict";
import test from "node:test";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { s3Client } from "../lib/s3.js";

process.env.MEDIA_BUCKET_NAME = "media-test";
const path = "/posts/processed/creator/post/video/hls/master.m3u8";

test("signed playlists propagate playback credentials without allowing storage", async t => {
  const { handler } = await import("./get-signed-hls-manifest.js");
  t.mock.method(s3Client, "send", async (command: unknown) => {
    assert.ok(command instanceof GetObjectCommand);
    assert.equal(command.input.Bucket, "media-test");
    assert.equal(command.input.Key, path.slice(1));
    return { Body: { transformToString: async () => "#EXTM3U\nsegment.ts" } };
  });
  const result = await handler({
    rawPath: path,
    rawQueryString: "Hls-Policy=p&Hls-Signature=s&Hls-Key-Pair-Id=k"
  } as APIGatewayProxyEventV2);
  assert.equal(result.statusCode, 200);
  assert.equal(result.headers?.["cache-control"], "private, no-store");
  assert.equal(result.headers?.["content-type"], "application/vnd.apple.mpegurl");
  assert.equal(result.body, "#EXTM3U\nsegment.ts?Policy=p&Signature=s&Key-Pair-Id=k");
});

test("playlist denials are uncacheable and skip S3", async t => {
  const { handler } = await import("./get-signed-hls-manifest.js");
  t.mock.method(s3Client, "send", () => assert.fail("Unexpected S3 request"));
  const result = await handler({ rawPath: path, rawQueryString: "" } as APIGatewayProxyEventV2);
  assert.equal(result.statusCode, 403);
  assert.equal(result.headers?.["cache-control"], "private, no-store");
});
