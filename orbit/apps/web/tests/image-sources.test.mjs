import test from "node:test";
import assert from "node:assert/strict";
import { imageSources } from "../src/features/post-feed/image-sources.ts";

const preview = "https://cdn.test/image.jpg?Expires=123&Signature=one&Key-Pair-Id=abc";
const renewed = "https://cdn.test/image.jpg?Expires=456&Signature=two&Key-Pair-Id=def";

test("activating a preview or returning to a cached post keeps the existing signed image", () => {
  assert.deepEqual(imageSources(preview, renewed), [preview]);
  assert.deepEqual(imageSources(renewed, preview), [renewed]);
  assert.deepEqual(imageSources(preview, undefined), [preview]);
  assert.deepEqual(imageSources(undefined, renewed), [renewed]);
});

test("a new rendition loads alongside the preview until it is decoded", () => {
  for (const next of [renewed + "&width=1080", "https://cdn.test/full.jpg"]) {
    assert.deepEqual(imageSources(preview, next), [preview, next]);
    assert.deepEqual(imageSources(next, next), [next]);
  }
});
