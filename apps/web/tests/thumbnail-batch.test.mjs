import assert from "node:assert/strict";
import test from "node:test";
import { createThumbnailBatch } from "../src/features/profile/thumbnail-batch.ts";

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
