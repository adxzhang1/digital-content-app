import assert from "node:assert/strict";
import test from "node:test";
import {
  previewQueries,
  previewRadius,
} from "../src/features/post-feed/preview-window.ts";

const posts = Array.from({ length: 12 }, (_, index) => ({
  postId: index,
  thumbnail: { type: "VIDEO", url: "poster" },
}));
const expired = (url) => url === "expired";

test("keep previews across two quick swipes and a reversal without opening more streams", () => {
  for (const active of [4, 5, 6, 5]) {
    assert.ok(active - previewRadius <= 3 && active + previewRadius >= 7);
    const queries = previewQueries(posts, active, expired);
    assert.deepEqual(
      queries.map((q) => q.post.postId),
      [active - 1, active + 1],
    );
  }
  assert.equal(previewRadius, 3);
});

test("refresh missing and expired previews early, but skip valid distant images and out-of-window posts", () => {
  const feed = posts.slice();
  feed[1] = { postId: 1, thumbnail: { type: "IMAGE", url: "valid" } };
  feed[2] = { postId: 2, thumbnail: null };
  feed[3] = { postId: 3, thumbnail: { url: "expired" } };
  feed[4] = { postId: 4, thumbnail: null };
  const queries = previewQueries(feed, 0, expired);
  assert.deepEqual(
    queries.filter((q) => q.fetchDetail).map((q) => q.post.postId),
    [2, 3],
  );
  assert.deepEqual(previewQueries(feed, -1, expired), []);
});
