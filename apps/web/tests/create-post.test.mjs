import test from "node:test";
import assert from "node:assert/strict";
import { mediaError, moveMedia } from "../src/features/create-post/media.ts";

test("publish validates the combined selection, including additional files", () => {
  const image = { type: "image/png", size: 1 };
  const video = { type: "video/mp4", size: 50 * 1024 * 1024 };
  assert.equal(mediaError([video]), "");
  assert.equal(mediaError(Array(10).fill(image)), "");
  for (const files of [
    [],
    [video, image],
    [video, video],
    [{ ...video, size: video.size + 1 }],
    [{ ...image, size: 0 }],
    [{ type: "application/pdf", size: 12 }],
    Array(11).fill(image),
  ])
    assert.ok(mediaError(files));
});
test("moving the cover preserves file identity and upload order", () => {
  const original = ["one", "two", "three"];
  const next = moveMedia(original, 2, 0);
  assert.deepEqual(next, ["three", "one", "two"]);
  assert.deepEqual(moveMedia(next, 0, 2), original);
  assert.equal(moveMedia(original, 0, -1), original);
});
