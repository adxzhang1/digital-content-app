import assert from "node:assert/strict";
import test from "node:test";
import { maxImageBytes } from "@digital-content/core/media";
import { loadImage } from "./image-input.js";
import { s3Client } from "./s3.js";

test("empty and oversized images use the same error even without a content length", async t => {
  let input = new Uint8Array(0);
  t.mock.method(s3Client, "send", async () => ({
    Body: { transformToByteArray: async () => input }
  }));
  const message = "Invalid profile picture size.";
  await assert.rejects(loadImage("media", "avatar", message), { message });
  input = new Uint8Array(maxImageBytes + 1);
  await assert.rejects(loadImage("media", "avatar", message), { message });
  await assert.rejects(loadImage("media", "post"), { message: "Invalid image size." });
});
