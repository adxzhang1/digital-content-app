import test from "node:test";
import assert from "node:assert/strict";
import { nextFeedCursor } from "../src/features/discover/feed-cursor.ts";

test("Following visits each group once before resuming the oldest unfinished page", () => {
  const pages = [];
  const requested = [];
  function advance(cursor, nextGroup, moreHere) {
    pages.push({ nextCursor: "old-order", followingPage: { nextGroup, moreHere } });
    requested.push(cursor);
    return nextFeedCursor(pages.at(-1), pages, requested);
  }
  assert.equal(advance("", "b", "a2"), "b");
  assert.equal(advance("b", "c", "b2"), "c");
  assert.equal(advance("c"), "a2"); // Empty final group
  assert.equal(advance("a2", undefined, "a3"), "b2");
  assert.equal(advance("b2", undefined, "b3"), "a3");
  assert.equal(advance("a3"), "b3");
  assert.equal(advance("b3"), undefined);
});

test("repeated positions cannot cycle or suppress other queued groups", () => {
  const pages = [
    { followingPage: { nextGroup: "b", moreHere: "a2" } },
    { followingPage: { nextGroup: "b", moreHere: "b" } },
  ];
  assert.equal(nextFeedCursor(pages[1], pages, ["", "b"]), "a2");
  assert.equal(nextFeedCursor(pages[1], pages, ["", "b", "a2"]), undefined);
});

test("Spotlight, Orbits and older servers keep their original cursor behavior", () => {
  const page = { nextCursor: "later" };
  assert.equal(nextFeedCursor(page, [page], [""]), "later");
  assert.equal(nextFeedCursor(page, [page], ["", "later"]), undefined);
  assert.equal(nextFeedCursor({}, [{}], [""]), undefined);
});
