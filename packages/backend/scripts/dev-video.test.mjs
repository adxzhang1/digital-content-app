import assert from "node:assert/strict";
import test from "node:test";
import { fixedVideo, verifyStream } from "./dev-video.mjs";

const origin = "https://media.test";
const root = "/posts/processed/creator/post/";
const mediaId = "m_0193ee1b-036f-7f97-895f-6d1279c17539";
const query = "?Policy=test&Signature=test&Key-Pair-Id=test";
const url = origin + root + "0-" + mediaId + "/hls/master.m3u8" + query;
const video = { mediaId, type: "VIDEO", sources: { hls: { url } } };

function manifest(lines) {
  return new Response("#EXTM3U\n" + lines.join("\n"), { headers: { "cache-control": "private, no-store" } });
}

test("video acceptance is pinned to the short bundled motion clip and dev region", () => {
  const original = process.env.AWS_REGION;
  try {
    process.env.AWS_REGION = "us-west-2";
    assert.equal(fixedVideo().byteLength, 1921780);
    process.env.AWS_REGION = "us-east-1";
    assert.throws(() => fixedVideo(), /limited/);
  } finally {
    if (original === undefined) delete process.env.AWS_REGION;
    else process.env.AWS_REGION = original;
  }
});

test("delivery check requires both playlists, signed segments and unsigned denials", async t => {
  let signed = 0;
  let denied = 0;
  t.mock.method(globalThis, "fetch", async (target, options) => {
    assert.equal(target.origin, origin);
    assert.equal(options.redirect, "error");
    if (!target.search) {
      denied++;
      return new Response("", { status: 403 });
    }
    signed++;
    if (String(target) === url) return manifest(["master-720.m3u8" + query, "master-480.m3u8" + query]);
    if (target.pathname.endsWith(".m3u8")) {
      return manifest([target.pathname.split("/").at(-1).slice(0, -5) + "_00001.ts" + query]);
    }
    assert.equal(options.headers.range, "bytes=0-375");
    const ts = new Uint8Array(376);
    ts[0] = ts[188] = 0x47;
    return new Response(ts, { status: 206 });
  });
  await verifyStream(origin, root, video);
  assert.equal(signed, 5);
  assert.equal(denied, 3);
});

test("a changed distribution or unrelated object never receives playback credentials", async t => {
  for (const target of ["https://other.test/master-720.m3u8", "../master-720.m3u8", "master-720.txt"]) {
    const fetch = t.mock.method(globalThis, "fetch", async url => {
      if (!url.search) return new Response("", { status: 403 });
      return manifest([target + query, "master-480.m3u8" + query]);
    });
    await assert.rejects(verifyStream(origin, root, video), /Unexpected HLS target/);
    assert.equal(fetch.mock.callCount(), 2);
    fetch.mock.restore();
  }
});
