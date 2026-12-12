import assert from "node:assert/strict";
import test from "node:test";
import { fetchFreshMedia, mediaRefreshOptions, refreshDelay } from "../src/features/profile/media-refresh.ts";

test("refresh the grid one minute before its earliest signed thumbnail expires", () => {
  const posts = [null, 300, 200].map(seconds => ({
    thumbnail: seconds ? { url: `https://cdn.test/image?Expires=${seconds}` } : null,
  }));
  assert.equal(refreshDelay(posts, 100_000), 40_000);
});

test("expired HLS folder policies refresh on return even with a fresh poster", () => {
  const policy = { Statement: [{ Condition: { DateLessThan: { "AWS:EpochTime": 1 } } }] };
  const encoded = btoa(JSON.stringify(policy)).replaceAll("=", "_");
  const url = `https://cdn.test/master.m3u8?Policy=${encoded}`;
  const data = { media: [{ url: "https://cdn.test/p?Expires=4000000000", sources: { hls: { url } } }] };
  const query = { state: { data } };
  assert.equal(mediaRefreshOptions.refetchOnWindowFocus(query), "always");
  assert.equal(mediaRefreshOptions.refetchInterval(query), 30_000);
});

test("unsigned or malformed links do not trigger polling", () => {
  assert.equal(refreshDelay({ media: [{ url: "https://cdn.test/p" }, { url: "https://cdn.test/p?Policy=!" }] }), false);
});

test("an expired first response is replaced before rendering and retries are bounded", async () => {
  const expired = [{ thumbnail: { url: "https://cdn.test/p?Expires=1" } }];
  const fresh = [{ thumbnail: { url: "https://cdn.test/p?Expires=4000000000" } }];
  let calls = 0;
  const result = await fetchFreshMedia(async () => ++calls === 1 ? expired : fresh);
  assert.equal(result, fresh);
  assert.equal(calls, 2);
  calls = 0;
  await fetchFreshMedia(async () => {
    calls++;
    return expired;
  });
  assert.equal(calls, 2);
});
