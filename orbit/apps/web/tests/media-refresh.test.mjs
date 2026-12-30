import assert from "node:assert/strict";
import test from "node:test";
import { isMediaExpired, fetchFreshMedia, activePostRefreshOptions, refreshDelay } from "../src/features/profile/media-refresh.ts";

test("thumbnail expiry is evaluated independently when a preview is needed", () => {
  assert.equal(isMediaExpired("https://cdn.test/p?Expires=100", 100_000), true);
  assert.equal(isMediaExpired("https://cdn.test/p?Expires=101", 100_000), false);
  assert.equal(isMediaExpired("https://cdn.test/p", 100_000), false);
});

test("only the active post schedules renewal before its earliest media expiry", () => {
  const media = [300, 200].map(seconds => ({ url: `https://cdn.test/p?Expires=${seconds}` }));
  assert.equal(refreshDelay({ media }, 100_000), 40_000);
});

test("expired HLS folder policies refresh on return even with a fresh poster", () => {
  const policy = { Statement: [{ Condition: { DateLessThan: { "AWS:EpochTime": 1 } } }] };
  const encoded = btoa(JSON.stringify(policy)).replaceAll("=", "_");
  const url = `https://cdn.test/master.m3u8?Policy=${encoded}`;
  const data = { media: [{ url: "https://cdn.test/p?Expires=4000000000", sources: { hls: { url } } }] };
  const query = { state: { data } };
  assert.equal(activePostRefreshOptions.refetchOnWindowFocus(query), "always");
  assert.equal(activePostRefreshOptions.refetchInterval(query), false);
});

test("a failed renewal stops the timer while focus, remount and reconnect can recover", () => {
  const data = { media: [{ url: "https://cdn.test/p?Expires=4000000000" }] };
  for (const previous of [data, undefined]) {
    const query = { state: { status: "error", data: previous } };
    assert.equal(activePostRefreshOptions.refetchInterval(query), false);
    assert.equal(activePostRefreshOptions.refetchOnWindowFocus(query), "always");
    assert.equal(activePostRefreshOptions.refetchOnMount(query), "always");
    assert.equal(activePostRefreshOptions.refetchOnReconnect(query), "always");
  }
});

test("unsigned or malformed links do not trigger polling", () => {
  assert.equal(refreshDelay({ media: [{ url: "https://cdn.test/p" }, { url: "https://cdn.test/p?Policy=!" }] }), false);
});

test("an expired first response is replaced before rendering and retries are bounded", async () => {
  const expired = { media: [{ url: "https://cdn.test/p?Expires=1" }] };
  const fresh = { media: [{ url: "https://cdn.test/p?Expires=4000000000" }] };
  let calls = 0;
  const result = await fetchFreshMedia(async () => ++calls === 1 ? expired : fresh);
  assert.equal(result, fresh);
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(fetchFreshMedia(async () => {
    calls++;
    return expired;
  }), /expired/);
  assert.equal(calls, 2);
});

test("a device clock behind the server cannot overflow browser timers", () => {
  const data = { media: [{ url: "https://cdn.test/p?Expires=4000000000" }] };
  assert.equal(activePostRefreshOptions.refetchInterval({ state: { data } }), 2_147_483_647);
});
