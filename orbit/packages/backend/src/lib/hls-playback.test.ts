import assert from "node:assert/strict";
import test from "node:test";
import { manifestQuery, readPlaybackSignature, rewritePlaylist } from "./hls-playback.js";

test("a nested playlist propagates one playback signature all the way to its segments", () => {
  const signature = new URLSearchParams({
    Policy: "folder-policy",
    Signature: "sample~-signature_",
    "Key-Pair-Id": "test-key"
  });
  const master = new URL("https://media.example.com/video/master.m3u8");
  master.search = manifestQuery(signature).toString();

  function rewriteAtOrigin(request: URL, playlist: string) {
    const forwarded = new URLSearchParams(request.search);
    for (const name of signature.keys()) forwarded.delete(name);
    const received = readPlaybackSignature(forwarded);
    assert.deepEqual(received, signature);
    return rewritePlaylist(playlist, received!);
  }

  const body = rewriteAtOrigin(master, '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,URI="audio.m3u8"\nvideo.m3u8');
  const audioUri = body.match(/URI="([^"]+)"/)?.[1];
  assert.ok(audioUri);
  for (const uri of [audioUri, body.split("\n")[2]]) {
    const child = new URL(uri, master);
    assert.equal(child.search, master.search);
    const playlist = rewriteAtOrigin(child, "#EXTM3U\nclip.ts?v=2#part");
    const segment = new URL(playlist.split("\n")[1], child);
    assert.equal(segment.hash, "#part");
    assert.equal(segment.searchParams.get("v"), "2");
    segment.searchParams.delete("v");
    assert.deepEqual(segment.searchParams, signature);
  }
});

test("incomplete and duplicate forwarded credentials are rejected", () => {
  assert.equal(readPlaybackSignature(new URLSearchParams("Hls-Policy=p")), undefined);
  assert.equal(readPlaybackSignature(new URLSearchParams(
    "Hls-Policy=p&Hls-Signature=a&Hls-Signature=b&Hls-Key-Pair-Id=k"
  )), undefined);
});
