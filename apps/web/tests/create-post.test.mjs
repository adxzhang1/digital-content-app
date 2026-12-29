import test from "node:test";
import assert from "node:assert/strict";
import { acceptedTypes, mediaError, moveMedia, uploadInBatches } from "../src/features/create-post/media.ts";

import { canPublish, previewFor, visiblePosts } from "../src/features/create-post/studio.ts";

test("publish validates the combined selection, including additional files", () => {
  const image = { type: "image/png", size: 1 };
  const video = { type: "video/mp4", size: 50 * 1024 * 1024 };
  assert.equal(mediaError([video]), "");
  assert.equal(mediaError(Array(10).fill(image)), "");
  assert.match(mediaError([image, { ...image, size: 10 * 1024 ** 2 + 1 }]), /10 MB/);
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

test("every picker format accepts the current size limit and rejects one byte more", () => {
  assert.deepEqual(acceptedTypes, [
    "image/jpeg", "image/png", "image/webp", "video/mp4", "video/quicktime", "video/webm",
  ]);
  for (const type of acceptedTypes) {
    const photo = type.startsWith("image/");
    const size = (photo ? 10 : 50) * 1024 ** 2;
    assert.equal(mediaError([{ type, size }]), "");
    assert.match(mediaError([{ type, size: size + 1 }]), photo ? /10 MB/ : /50 MB/);
  }
});

test("limit concurrent uploads and preserve file-to-reservation pairing", async () => {
  const files = Array.from({ length: 10 }, (_, i) => ({ name: "photo-" + i }));
  const positions = [];
  let active = 0;
  let peak = 0;
  await uploadInBatches(files, new AbortController().signal, async (file, index) => {
    peak = Math.max(peak, ++active);
    assert.equal(file, files[index]);
    positions.push(index);
    await new Promise(resolve => setImmediate(resolve));
    active--;
  });
  assert.equal(peak, 3);
  assert.deepEqual(positions, files.map((_, index) => index));
});

test("canceling an upload prevents workers from starting remaining files", async () => {
  const controller = new AbortController();
  const positions = [];
  await assert.rejects(uploadInBatches(Array(10).fill({}), controller.signal, async (_, i) => {
    positions.push(i);
    controller.abort();
  }), { name: "AbortError" });
  assert.deepEqual(positions, [0]);
});

test("membership status gates paid publishing and never silently broadens a draft", () => {
  assert.equal(canPublish("PUBLIC", false), true);
  assert.equal(canPublish("FOLLOWERS", false), true);
  assert.equal(canPublish("MEMBERS", false), false);
  assert.equal(canPublish("MEMBERS", true), true);
  assert.equal(canPublish("SIGNED_IN", true), false);
  assert.equal(canPublish("UNKNOWN", true), false);
});

test("library narrows the loaded results without resorting the cached feed", () => {
  const old = { caption: "", likeCount: 4 };
  const open = { visibility: "PUBLIC", caption: "A photo", likeCount: 12, commentCount: 0 };
  const exclusive = { visibility: "MEMBERS", caption: "Photos", likeCount: 1, commentCount: 2 };
  const posts = Object.freeze([old, open, exclusive]);
  assert.deepEqual(visiblePosts(posts, "ALL", "likes", ""), [open, old, exclusive]);
  assert.deepEqual(visiblePosts(posts, "MEMBERS", "newest", "  pHoTo "), [exclusive]);
  assert.deepEqual(visiblePosts(posts, "ALL", "comments", ""), [exclusive, old, open]);
  assert.deepEqual(visiblePosts(posts, "SIGNED_IN", "newest", ""), [old]);
});

test("only an explicitly written preview for a restricted audience can become public", () => {
  for (const audience of ["PUBLIC", "SIGNED_IN", undefined, "UNKNOWN"]) {
    assert.equal(previewFor(audience, "Public detail"), undefined);
  }
  for (const audience of ["FOLLOWERS", "MEMBERS"]) {
    assert.equal(previewFor(audience, "  Public detail  "), "Public detail");
    assert.equal(previewFor(audience, "  "), undefined);
    assert.equal(previewFor(audience), undefined);
  }
  const post = { caption: "Private caption", publicPreview: "Public detail" };
  assert.deepEqual(visiblePosts([post], "ALL", "newest", "DETAIL"), [post]);
});
