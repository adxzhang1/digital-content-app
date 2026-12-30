import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import type { APIGatewayProxyEventV2, SQSEvent } from "aws-lambda";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { SSMClient } from "@aws-sdk/client-ssm";
import { BatchGetCommand, GetCommand, QueryCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import sharp from "sharp";
import { documentClient } from "../lib/dynamodb.js";
import { s3Client } from "../lib/s3.js";
import { toPostResponse } from "../lib/posts.js";
import { getMediaSigningConfig } from "../lib/media-config.js";

Object.assign(process.env, {
  MEDIA_BUCKET_NAME: "media", POSTS_TABLE_NAME: "posts", PROFILES_TABLE_NAME: "profiles",
  MEDIACONVERT_ROLE_ARN: "test", MEDIA_BASE_URL: "https://cdn.test",
  MEDIA_SIGNING_KEY_PAIR_ID: "test", MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME: "test"
});

test("only the cover gets a WebP preview, shared by grid and refresh while feed uses JPEG", async t => {
  const { handler: processMedia } = await import("./process-post-media.js");
  const { handler: getPosts } = await import("./get-profile-posts.js");
  const original = await sharp({
    create: { width: 1600, height: 1200, channels: 3, background: "orange" }
  }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const uploaded = new Map<string, Buffer>();
  t.mock.method(s3Client, "send", async (command: unknown) => {
    if (command instanceof GetObjectCommand) {
      return { Body: { transformToByteArray: async () => original } };
    }
    assert.ok(command instanceof PutObjectCommand);
    uploaded.set(command.input.Key!, command.input.Body as Buffer);
    return {};
  });
  const post = {
    profileId: "creator", postId: "abc", status: "PROCESSING",
    media: [1, 0].map(position => ({
      mediaId: "m" + position, originalKey: "original" + position, position, type: "IMAGE"
    }))
  };
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: command.input.TableName === "profiles"
      ? { profileId: "creator", username: "creator" } : post };
    if (command instanceof TransactWriteCommand) {
      const values = command.input.TransactItems![0].Update!.ExpressionAttributeValues!;
      post.media = values[":media"];
      post.status = values[":ready"];
      return {};
    }
    if (command instanceof QueryCommand) return { Items: [post] };
    assert.ok(command instanceof BatchGetCommand);
    return { Responses: { posts: [post] } };
  });
  await processMedia({ Records: [{ body: JSON.stringify({ postId: "abc" }) }] } as SQSEvent);
  assert.equal(post.status, "READY");
  const jpegKey = [...uploaded.keys()].find(key => key.endsWith("/0.jpg"))!;
  assert.match(jpegKey, /^posts\/processed\/images-v2\/creator\/abc\/[a-f0-9-]+\/0\.jpg$/);
  const prefix = jpegKey.slice(0, -4);
  assert.equal(uploaded.size, 3);
  const preview = await sharp(uploaded.get(prefix + "-preview.webp")).metadata();
  assert.deepEqual([preview.format, preview.width, preview.height], ["webp", 450, 600]);
  assert.equal((await sharp(uploaded.get(prefix + ".jpg")).metadata()).width, 1080);

  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  t.mock.method(SSMClient.prototype, "send", async () => ({
    Parameter: { Value: privateKey.export({ type: "pkcs8", format: "pem" }) }
  }));
  const event = {
    requestContext: { authorizer: { lambda: { firebaseUid: "uid", userId: "viewer", profileId: "other" } } },
    pathParameters: { username: "creator" }
  } as unknown as APIGatewayProxyEventV2;
  const list = JSON.parse((await getPosts(event)).body!);
  const refresh = JSON.parse((await getPosts({
    ...event, queryStringParameters: { thumbnailIds: "abc" }
  })).body!);
  for (const { thumbnail } of [list.posts[0], refresh.thumbnails[0]]) {
    assert.equal(new URL(thumbnail.url).pathname, "/" + prefix + "-preview.webp");
    assert.deepEqual([thumbnail.width, thumbnail.height], [450, 600]);
  }
  const detail = await toPostResponse(post, getMediaSigningConfig());
  assert.equal(new URL(detail.media[0].url!).pathname, "/" + prefix + ".jpg");
  assert.ok("previewImage" in post.media[0]);
  assert.ok(!("gridPreview" in post.media[0]));
  Reflect.deleteProperty(post.media[0], "previewImage");
  Object.assign(post.media[0], {
    gridPreview: { key: prefix + "-grid.webp", width: 450, height: 600 }
  });
  const earlier = JSON.parse((await getPosts(event)).body!);
  assert.equal(new URL(earlier.posts[0].thumbnail.url).pathname, "/" + prefix + "-grid.webp");
  Reflect.deleteProperty(post.media[0], "gridPreview");
  const legacy = JSON.parse((await getPosts(event)).body!);
  assert.equal(new URL(legacy.posts[0].thumbnail.url).pathname, "/" + prefix + ".jpg");
});

test("video completion retains the poster and never enlarges small previews", async t => {
  const { handler } = await import("./complete-post-video-processing.js");
  const poster = await sharp({
    create: { width: 320, height: 180, channels: 3, background: "green" }
  }).jpeg().toBuffer();
  const thumbnailKey = "posts/processed/creator/abc/0-m0/thumbnail.0000000.jpg";
  let output: Buffer | undefined;
  t.mock.method(s3Client, "send", async (command: unknown) => {
    if (command instanceof GetObjectCommand) {
      assert.equal(command.input.Key, thumbnailKey);
      return { Body: { transformToByteArray: async () => poster } };
    }
    assert.ok(command instanceof PutObjectCommand);
    assert.equal(command.input.ContentType, "image/webp");
    output = command.input.Body as Buffer;
    return {};
  });
  let published = false;
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) {
      return { Item: { profileId: "creator", postId: "abc", status: "PROCESSING", media: [{ thumbnailKey }] } };
    }
    assert.ok(command instanceof TransactWriteCommand);
    const [item] = command.input.TransactItems![0].Update!.ExpressionAttributeValues![":media"];
    assert.equal(item.thumbnailKey, thumbnailKey);
    assert.equal(item.previewImage.key, thumbnailKey.replace(".jpg", "-preview.webp"));
    published = true;
    return {};
  });
  await handler({
    detail: { status: "COMPLETE", userMetadata: { postId: "abc" } }
  } as Parameters<typeof handler>[0]);
  assert.ok(published && output);
  const info = await sharp(output).metadata();
  assert.deepEqual([info.format, info.width, info.height], ["webp", 320, 180]);
});
