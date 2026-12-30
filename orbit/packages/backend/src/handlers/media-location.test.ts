import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { SQSEvent } from "aws-lambda";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import sharp from "sharp";
import { documentClient } from "../lib/dynamodb.js";
import { mediaConvertClient } from "../lib/mediaconvert.js";
import { s3Client } from "../lib/s3.js";

Object.assign(process.env, {
  MEDIA_BUCKET_NAME: "media", POSTS_TABLE_NAME: "posts", PROFILES_TABLE_NAME: "profiles",
  MEDIACONVERT_ROLE_ARN: "test"
});

const formats = ["jpeg", "png", "webp"] as const;
const marker = "synthetic-camera-description";
const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
  '<rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="12,34.567N" ' +
  'exif:GPSLongitude="78,10.11E"/></rdf:RDF></x:xmpmeta>';

// Verify that the encoder really wrote the synthetic GPS coordinates. A
// fixture with no location data could otherwise make the regression pass.
function verifyGps(exif: Buffer) {
  const tiff = exif.subarray(exif.toString("ascii", 0, 4) === "Exif" ? 6 : 0);
  const littleEndian = tiff.toString("ascii", 0, 2) === "II";
  const short = (at: number) => littleEndian ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at);
  const long = (at: number) => littleEndian ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at);
  function pointer(directory: number, tag: number) {
    for (let i = 0; i < short(directory); i++) {
      const entry = directory + 2 + 12 * i;
      if (short(entry) === tag) return long(entry + 8);
    }
    assert.fail("Missing synthetic EXIF tag " + tag);
  }
  const gps = pointer(long(4), 0x8825);
  assert.equal(long(pointer(gps, 2)), 12); // Latitude degrees
  assert.equal(long(pointer(gps, 4)), 78); // Longitude degrees
}

async function taggedImage(format: typeof formats[number]) {
  const bytes = await sharp({
    create: { width: 440, height: 680, channels: 3, background: "blue" }
  }).withExif({
    IFD0: { ImageDescription: marker },
    IFD3: {
      GPSLatitudeRef: "N", GPSLatitude: "12/1 34/1 56/1",
      GPSLongitudeRef: "E", GPSLongitude: "78/1 10/1 11/1"
    }
  }).withXmp(xmp).toFormat(format).toBuffer();
  const input = await sharp(bytes).metadata();
  assert.ok(input.exif && input.exif.includes(marker));
  assert.ok(input.xmp?.includes("GPSLatitude"));
  verifyGps(input.exif);
  return bytes;
}

function capture(t: TestContext, rows: Record<string, object>, inputs: Map<string, Buffer>) {
  const outputs = new Map<string, Buffer>();
  t.mock.method(mediaConvertClient, "send", async () => assert.fail("Unexpected video dispatch"));
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: rows[command.input.Key!.PK] };
    assert.ok(command instanceof TransactWriteCommand);
    return {};
  });
  t.mock.method(s3Client, "send", async (command: unknown) => {
    if (command instanceof GetObjectCommand) {
      const data = inputs.get(command.input.Key!);
      assert.ok(data);
      return { Body: { transformToByteArray: async () => data } };
    }
    assert.ok(command instanceof PutObjectCommand);
    const { Key, Body, Metadata } = command.input;
    assert.ok(Key && Buffer.isBuffer(Body));
    assert.equal(Metadata, undefined);
    outputs.set(Key.split("/").at(-1)!, Body);
    return {};
  });
  return async (...names: string[]) => {
    assert.deepEqual([...outputs.keys()].sort(), names.sort());
    for (const [name, data] of outputs) {
      const info = await sharp(data).metadata();
      assert.equal(info.exif, undefined, name);
      assert.equal(info.xmp, undefined, name);
      assert.equal(info.iptc, undefined, name);
      for (const tag of [marker, "GPSLatitude", "GPSLongitude"]) assert.ok(!data.includes(tag), name);
    }
  };
}

const creator = { profileId: "creator", userId: "owner" };
const processing = { ...creator, status: "PROCESSING", createdAt: "2026-05-03T12:00:00.000Z" };
const queue = (body: object) => ({ Records: [{ body: JSON.stringify(body) }] }) as SQSEvent;

test("all photos in an album and its WebP preview omit embedded location data", async t => {
  const { handler } = await import("./process-post-media.js");
  const media = formats.map((format, position) => ({
    mediaId: "m" + position, position, type: "IMAGE", originalKey: format
  }));
  const inputs = new Map<string, Buffer>();
  for (const format of formats) inputs.set(format, await taggedImage(format));
  const verify = capture(t, {
    "PROFILE#creator": creator, "POST#album": { ...processing, postId: "album", media }
  }, inputs);
  assert.deepEqual(await handler(queue({ postId: "album" })), { batchItemFailures: [] });
  await verify("0.jpg", "1.jpg", "2.jpg", "0-preview.webp");
});

for (const format of formats) {
  test(`both avatar sizes omit embedded location data from ${format} uploads`, async t => {
    const { handler } = await import("./process-profile-picture.js");
    const verify = capture(t, {
      "PROFILE#creator": creator,
      "PROFILE_IMAGE#avatar": { ...processing, imageId: "avatar", originalKey: format }
    }, new Map([[format, await taggedImage(format)]]));
    assert.deepEqual(await handler(queue({ profileId: "creator", imageId: "avatar" })), { batchItemFailures: [] });
    await verify("320.webp", "160.webp");
  });
}

test("the WebP video preview omits embedded location data even with a tagged input poster", async t => {
  const { handler } = await import("./complete-post-video-processing.js");
  const key = "posts/processed/creator/video/0-clip/thumbnail.0000000.jpg";
  const verify = capture(t, {
    "POST#video": {
      ...processing, postId: "video", dispatchId: "attempt", mediaConvertJobId: "job",
      media: [{ type: "VIDEO", thumbnailKey: key }]
    }
  }, new Map([[key, await taggedImage("jpeg")]]));
  await handler({
    detail: { status: "COMPLETE", jobId: "job", userMetadata: { postId: "video", dispatchId: "attempt", bucket: "media" } }
  } as Parameters<typeof handler>[0]);
  await verify("thumbnail.0000000-preview.webp");
});
