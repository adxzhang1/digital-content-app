import assert from "node:assert/strict";
import test from "node:test";
import { readPending, storePending } from "../src/features/create-post/recovery.ts";

function openTab(t) {
  const data = new Map();
  globalThis.window = {
    sessionStorage: {
      getItem: key => data.get(key),
      setItem: (key, value) => data.set(key, value),
      removeItem: key => data.delete(key),
    },
  };
  t.after(() => { delete globalThis.window; });
  return data;
}

test("Studio persists only an owner's recovery reference, never a retry body", t => {
  const data = openTab(t);
  const reference = { postId: "post_test", draftId: "draft", recovery: true, retryAt: 1000 };
  const retry = { caption: "Private", media: [{ originalKey: "private-key" }] };
  storePending("a", { ...reference, retry });
  assert.deepEqual(JSON.parse(data.get("pending-post:a")), reference);
  assert.deepEqual(readPending("a"), reference);
  assert.equal(readPending("b"), null);
  storePending("a", { ...reference, recovery: false, retry });
  assert.equal(data.size, 0);
  storePending("a", reference);
  storePending("a", null);
  assert.equal(readPending("a"), null);
});

test("legacy post IDs remain trackable and malformed records cannot supply retry content", t => {
  const data = openTab(t);
  data.set("pending-post:a", "post_legacy");
  assert.deepEqual(readPending("a"), { postId: "post_legacy" });
  data.set("pending-post:a", JSON.stringify({ postId: "post_test", retry: {}, recovery: true }));
  assert.deepEqual(readPending("a"), { postId: "post_test" });
  for (const value of ["null", "{", "post_bad/id", '{"postId":42}']) {
    data.set("pending-post:a", value);
    assert.equal(readPending("a"), null);
  }
});

test("blocked tab storage leaves publishing available", t => {
  globalThis.window = { get sessionStorage() { throw new Error("Storage disabled"); } };
  t.after(() => { delete globalThis.window; });
  storePending("a", { postId: "post_1", draftId: "draft1", recovery: true });
  assert.equal(readPending("a"), null);
});
