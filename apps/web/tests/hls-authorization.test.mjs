import assert from "node:assert/strict";
import test from "node:test";
import {
  authorizeRequest, createPlaybackLoader, playbackResource,
} from "../src/features/post-feed/hls-authorization.ts";

const folder = "https://cdn.test/video/1/";
const manifest = n => folder + "master.m3u8?asset=a&Policy=p" + n +
  "&Signature=s" + n + "&Key-Pair-Id=k" + n + "&Hls-Signature=s" + n;

test("rotation keeps stream identity and replaces stale playlist and segment signatures", () => {
  assert.equal(playbackResource(manifest(1)), playbackResource(manifest(2)));
  assert.notEqual(playbackResource(manifest(1)), playbackResource(manifest(1).replace("asset=a", "asset=b")));
  for (const path of ["levels/high.m3u8", "levels/1.ts"]) {
    const request = path + "?v=1&v=2&Signature=old&Signature=older&Hls-Policy=old#frag";
    const url = new URL(authorizeRequest(request, new URL(manifest(2))));
    assert.equal(url.hash, "#frag");
    assert.deepEqual(url.searchParams.getAll("v"), ["1", "2"]);
    for (const [field, value] of [["Policy", "p2"], ["Signature", "s2"], ["Key-Pair-Id", "k2"]]) {
      assert.deepEqual(url.searchParams.getAll(field), [value]);
      assert.deepEqual(url.searchParams.getAll("Hls-" + field), path.endsWith(".ts") ? [] : [value]);
    }
  }
});

test("credentials stay in the exact CDN origin and video folder", () => {
  for (const path of [
    "//other.test/video/1/x", "http://cdn.test/video/1/x", "https://cdn.test:999/video/1/x",
    "/video/10/x", "../2/x", "%2e%2e/2/x", "a%2f..%2f../x", "%252e%252e/x",
  ]) assert.throws(() => authorizeRequest(path, new URL(manifest(1))), /outside/);
  assert.throws(() => authorizeRequest("x", new URL(folder + "master.m3u8")), /Missing/);
});

function player(renew) {
  const requests = [];
  const errors = [];
  const controller = new AbortController();
  class Loader {
    stats = { loading: {} };
    constructor(config) { this.config = config; }
    load(context, config, callbacks) {
      this.config.xhrSetup({
        open: (_, url) => requests.push({
          signature: new URL(url).searchParams.get("Signature"),
          fail: (code = 403) => callbacks.onError({ code }, context, null, this.stats),
          stats: this.stats,
        }),
      }, context.url);
    }
    destroy() {}
    abort() {}
  }
  const access = createPlaybackLoader(Loader, manifest(1), renew, controller.signal,
    () => errors.push("denied"));
  function request() {
    const loader = new access.loader({});
    loader.load({ url: folder + "1.ts" }, {}, { onError: error => errors.push(error.code) });
    return loader;
  }
  return { request, requests, errors, controller, update: access.update };
}

test("parallel 403s share one renewal, retry once and surface persistent denial", async () => {
  let renewals = 0;
  const p = player(async () => { renewals++; return manifest(2); });
  const first = p.request();
  p.request();
  await Promise.all(p.requests.map(r => r.fail()));
  assert.equal(renewals, 1);
  assert.deepEqual(p.requests.map(r => r.signature), ["s1", "s1", "s2", "s2"]);
  assert.equal(first.stats, p.requests[2].stats);
  await p.requests[2].fail();
  assert.equal(renewals, 1);
  assert.equal(p.requests.length, 4);
  assert.deepEqual(p.errors, [403, "denied"]);
});

test("late 403 uses proactive update, with independent credentials per player", async () => {
  const p = player(() => assert.fail("unnecessary renewal"));
  const other = player();
  p.request();
  assert.equal(p.update(manifest(3).replace("/1/", "/2/")), false);
  p.update(manifest(2));
  await p.requests[0].fail();
  other.request();
  assert.equal(other.requests[0].signature, "s1");
  assert.equal(p.requests[1].signature, "s2");
});

test("late renewal cannot overwrite newer credentials or retry cancelled requests", async () => {
  for (const action of ["abort", "unmount", "rotate"]) {
    const renewal = Promise.withResolvers();
    const p = player(() => renewal.promise);
    const loader = p.request();
    const pending = p.requests[0].fail();
    if (action === "abort") loader.abort();
    if (action === "unmount") p.controller.abort();
    if (action === "rotate") p.update(manifest(3));
    renewal.resolve(manifest(2));
    await pending;
    assert.deepEqual(p.requests.map(r => r.signature), action === "rotate" ? ["s1", "s3"] : ["s1"]);
    assert.deepEqual(p.errors, []);
  }
});

test("failed or misdirected refresh stops playback and other HTTP errors go to hls.js", async () => {
  for (const renew of [async () => { throw Error(); }, async () => manifest(2).replace("/1/", "/2/")]) {
    const p = player(renew);
    p.request();
    await p.requests[0].fail();
    assert.deepEqual(p.errors, [403, "denied"]);
    assert.equal(p.requests.length, 1);
  }
  const p = player();
  p.request();
  await p.requests[0].fail(500);
  assert.deepEqual(p.errors, [500]);
});
