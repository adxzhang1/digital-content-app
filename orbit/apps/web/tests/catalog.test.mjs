import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { creatorUrl, matches, orderedFeed, originals, uniqueCreators } from "../src/features/discover/catalog.ts";

test("a locked entry can be found by public preview without matching the private caption", () => {
  const post = { ...originals[0], locked: true, caption: "Private letterpress", publicPreview: "Inside the print shop" };
  assert.equal(matches(post, "Print Shop"), true);
  assert.equal(matches(post, "letterpress"), false);
  assert.equal(matches(post, "sunset"), false);
  assert.equal(matches(post, "Los Angeles"), false);
});

test("editorial galleries have local assets and separate routes from real creators", () => {
  assert.equal(uniqueCreators(originals.map(item => item.profile)).length, 7);
  for (const { postId, media, profile } of originals) {
    assert.ok(postId.startsWith("orbit-"));
    assert.match(creatorUrl(profile), /^\/explore\/\?creator=/);
    assert.ok(media.length > 0);
    for (const { url } of [...media, profile.image]) {
      assert.ok(existsSync(new URL("../public" + url, import.meta.url)));
    }
  }
  assert.equal(creatorUrl({ profileId: "p_1", username: "miareyes" }), "/profiles/miareyes/");
});

test("feed consistently merges live and local pages with a pinned share target", () => {
  const live = [{ postId: "a" }, { postId: "b" }, { postId: "a", locked: true }];
  const local = [{ postId: "orbit-1" }, { postId: "orbit-2" }];
  assert.deepEqual(orderedFeed(live, local, "orbit-2"), [local[1], live[2], live[1], local[0]]);
  assert.deepEqual(orderedFeed(live, [], "missing"), [live[2], live[1]]);
});

test("later pages append after the gallery, keeping positions even with repeated posts", () => {
  const page = [{ postId: "a" }, { postId: "b" }];
  const latest = { ...page[0], locked: true };
  const next = { postId: "c" };
  const gallery = originals.slice(0, 2);
  assert.deepEqual(orderedFeed([...page, latest, next], gallery, null, page.length),
    [latest, page[1], ...gallery, next]);
  assert.deepEqual(orderedFeed([next], gallery, null, 0), [...gallery, next]);
  assert.deepEqual(orderedFeed([...page, next], gallery, gallery[1].postId, page.length),
    [gallery[1], ...page, gallery[0], next]);
});

test("explore matches a handle, location, category or caption", () => {
  for (const query of ["@MiaReyes", "Los Angeles", "Photo", "daylight"]) {
    assert.ok(matches(originals[0], query));
  }
  assert.ok(!matches(originals[0], "new york"));
});

test("Originals are searchable by what appears in their images, including alternate spellings", () => {
  const hits = query => originals.filter(post => matches(post, query)).map(post => post.postId);
  assert.deepEqual(hits("sunset"), ["orbit-1", "orbit-7", "orbit-16"]);
  assert.deepEqual(hits("LA palm trees"), ["orbit-1", "orbit-10"]);
  assert.deepEqual(hits("Sunset Surf"), ["orbit-7", "orbit-16"]);
  assert.deepEqual(hits("sunset wave"), ["orbit-7"]);
  for (const query of ["Oahu", "Oʻahu", "O’ahu", "O'ahu", "Hawaiʻi"]) {
    assert.deepEqual(hits(query), ["orbit-7", "orbit-16"]);
  }
  assert.deepEqual(hits("Mía camera"), ["orbit-10"]);
});
