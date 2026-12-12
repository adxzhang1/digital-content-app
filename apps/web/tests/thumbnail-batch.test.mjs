import assert from "node:assert/strict";
import test from "node:test";
import { createThumbnailBatch, replaceThumbnails } from "../src/features/profile/thumbnail-batch.ts";

test("deduplicates IDs, limits batches and matches unordered results", async () => {
  const batches = [];
  const renew = createThumbnailBatch(async ids => {
    batches.push(ids);
    return new Map([...ids].reverse().map(id => [id, "url-" + id]));
  });
  const ids = ["0", ...Array.from({ length: 26 }, (_, i) => String(i))];
  assert.deepEqual(await Promise.all(ids.map(renew)), ids.map(id => "url-" + id));
  assert.deepEqual(batches.map(batch => batch.length), [24, 2]);
});

test("missing thumbnails and rejected batches settle without polling", async () => {
  let calls = 0;
  const renew = createThumbnailBatch(async () => {
    if (++calls === 1) throw new Error("offline");
    return new Map([["b", "ok"]]);
  });
  assert.equal(await renew("a"), undefined);
  assert.deepEqual(await Promise.all([renew("a"), renew("b")]), [undefined, "ok"]);
  assert.equal(calls, 2);
});

test("a renewed URL updates only its original preview and preserves list order", () => {
  const posts = [
    { postId: "a", thumbnail: { mediaId: "one", url: "expired" } },
    { postId: "b", thumbnail: { mediaId: "two", url: "valid" } },
    { postId: "c", thumbnail: null },
  ];
  const updated = replaceThumbnails(posts, new Map([["a", "fresh"], ["c", "missing"]]));
  assert.deepEqual(updated[0].thumbnail, { mediaId: "one", url: "fresh" });
  assert.equal(posts[0].thumbnail.url, "expired");
  assert.equal(updated[1], posts[1]);
  assert.equal(updated[2], posts[2]);
});

test("a duplicate ID arriving after dispatch shares the pending request", async () => {
  const response = Promise.withResolvers();
  let calls = 0;
  const renew = createThumbnailBatch(async () => {
    calls++;
    return response.promise;
  });
  const first = Array.from({ length: 24 }, (_, i) => renew(String(i)));
  assert.equal(calls, 1);
  const duplicate = renew("0");
  assert.equal(duplicate, first[0]);
  response.resolve(new Map([["0", "fresh"]]));
  assert.equal(await duplicate, "fresh");
  assert.equal(calls, 1);
  await renew("0");
  assert.equal(calls, 2);
});
