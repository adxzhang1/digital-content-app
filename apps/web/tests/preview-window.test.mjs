import assert from "node:assert/strict";
import test from "node:test";
import {
  previewQueries,
  previewWindow,
} from "../src/features/post-feed/preview-window.ts";

const posts = Array.from({ length: 12 }, (_, index) => ({
  postId: index,
  thumbnail: { type: "VIDEO", url: "poster" },
}));
const expired = (url) => url === "expired";

test("locked neighbors never cause a detail or media prefetch", () => {
  const feed = posts.map((post) => ({
    ...post,
    thumbnail: null,
    locked: post.postId === 1 || post.postId === 3,
  }));
  assert.deepEqual(
    previewQueries(feed, 2, expired).map(query => query.post.postId),
    [4],
  );
});

test("preload two ahead and one behind, including after reversing direction", () => {
  const missing = posts.map((post) => ({ ...post, thumbnail: null }));
  assert.deepEqual(previewWindow, { ahead: 2, behind: 1 });
  for (const active of [4, 5, 6, 5]) {
    assert.deepEqual(
      previewQueries(missing, active, expired).map((q) => q.post.postId),
      [active - 1, active + 1, active + 2],
    );
    assert.deepEqual(
      previewQueries(posts, active, expired).map((q) => q.post.postId),
      [active - 1, active + 1],
    );
  }
});

test("refresh expired previews within the window and clamp at feed boundaries", () => {
  const feed = posts.slice();
  feed[1] = { postId: 1, thumbnail: { type: "IMAGE", url: "valid" } };
  feed[2] = { postId: 2, thumbnail: { url: "expired" } };
  feed[3] = { postId: 3, thumbnail: null };
  const queries = previewQueries(feed, 0, expired);
  assert.deepEqual(
    queries.filter((q) => q.fetchDetail).map((q) => q.post.postId),
    [2],
  );
  assert.deepEqual(
    previewQueries(feed, 11, expired).map((q) => q.post.postId),
    [10],
  );
  assert.deepEqual(previewQueries(feed, -1, expired), []);
});
