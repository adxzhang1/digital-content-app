import assert from "node:assert/strict";
import test from "node:test";
import { bindVideoPlayback } from "../src/features/post-feed/bind-video-playback.ts";

function player() {
  const video = new EventTarget();
  video.ownerDocument = new EventTarget();
  video.ownerDocument.hidden = false;
  const calls = [];
  video.duration = 60;
  video.videoWidth = 1280;
  video.videoHeight = 720;
  video.play = async () => calls.push("play");
  video.pause = () => calls.push("pause");
  const fire = type => video.dispatchEvent(new Event(type));
  const bind = (resume = null) => {
    const source = new AbortController();
    const playback = bindVideoPlayback(video, {
      signal: source.signal,
      resume,
      onDimensions: () => calls.push("dimensions"),
      onReady: () => calls.push("ready"),
    });
    return { abort: () => source.abort(), playback };
  };
  return { bind, calls, fire, video };
}

test("hidden tabs pause active media without restarting a manually paused video", async () => {
  const { bind, calls, fire, video } = player();
  const show = visible => {
    video.ownerDocument.hidden = !visible;
    video.ownerDocument.dispatchEvent(new Event("visibilitychange"));
  };
  const { playback } = bind();
  fire("loadedmetadata");
  show(false);
  show(true);
  await playback.setPlaying(false);
  video.paused = true;
  show(false);
  show(true);
  assert.deepEqual(calls, ["dimensions", "play", "pause", "play", "pause"]);
});

test("iOS can pause the player before announcing the app switch", () => {
  const { bind, calls, fire, video } = player();
  bind();
  fire("loadedmetadata");
  video.paused = true;
  video.ownerDocument.hidden = true;
  video.ownerDocument.dispatchEvent(new Event("visibilitychange"));
  video.ownerDocument.hidden = false;
  video.ownerDocument.dispatchEvent(new Event("visibilitychange"));
  assert.deepEqual(calls, ["dimensions", "play", "play"]);
});

test("a concealed history entry cannot resume private audio before the session check", () => {
  const { bind, calls, fire, video } = player();
  const page = video.ownerDocument;
  page.defaultView = Object.assign(new EventTarget(), { matchMedia: () => null });
  let pending = false;
  page.documentElement = { hasAttribute: name => pending && name === "data-session-pending" };
  bind();
  fire("loadedmetadata");
  pending = true;
  page.dispatchEvent(new Event("visibilitychange"));
  page.defaultView.dispatchEvent(new Event("pageshow"));
  assert.deepEqual(calls, ["dimensions", "play", "pause"]);
  pending = false;
  page.defaultView.dispatchEvent(new Event("pageshow"));
  assert.equal(calls.at(-1), "play");
});

test("hidden startup defers autoplay and cannot restart a replaced source", () => {
  const { bind, calls, fire, video } = player();
  video.ownerDocument.hidden = true;
  const source = bind();
  fire("loadedmetadata");
  assert.deepEqual(calls, ["dimensions"]);
  source.abort();
  video.ownerDocument.hidden = false;
  video.ownerDocument.dispatchEvent(new Event("visibilitychange"));
  assert.deepEqual(calls, ["dimensions", "pause"]);
});

test("leaving during startup cancels pending playback on the shared element", () => {
  const { bind, calls, fire } = player();
  bind().abort();
  fire("loadedmetadata");
  fire("loadeddata");
  fire("playing");
  fire("resize");
  assert.deepEqual(calls, ["pause"]);
});

test("switching pauses the old video and only the new source starts", () => {
  const { bind, calls, fire } = player();
  const first = bind();
  fire("loadedmetadata");
  first.abort();
  bind();
  fire("loadedmetadata");
  fire("playing");
  assert.deepEqual(calls, ["dimensions", "play", "pause", "dimensions", "play", "ready"]);
});

test("renewing a paused source restores the frame without autoplay", () => {
  const { bind, calls, fire, video } = player();
  bind({ time: 12, paused: true });
  fire("loadedmetadata");
  fire("loadeddata");
  assert.equal(video.currentTime, 12);
  assert.deepEqual(calls, ["dimensions", "ready"]);
});

test("reduced motion opts out of autoplay, but an explicit play survives URL renewal", async () => {
  const { bind, calls, fire, video } = player();
  const preference = Object.assign(new EventTarget(), { matches: true });
  video.ownerDocument.defaultView = Object.assign(new EventTarget(), {
    matchMedia: () => preference,
  });
  const first = bind();
  fire("loadedmetadata");
  fire("loadeddata");
  assert.deepEqual(calls, ["dimensions", "ready"]);
  await first.playback.setPlaying(true);
  first.abort();
  const renewed = bind({ paused: false, time: 8 });
  fire("loadedmetadata");
  assert.equal(video.currentTime, 8);
  assert.equal(renewed.playback.wantsPlayback, true);
  assert.deepEqual(calls.slice(-4), ["play", "pause", "dimensions", "play"]);
  preference.dispatchEvent(Object.assign(new Event("change"), { matches: true }));
  assert.equal(renewed.playback.wantsPlayback, false);
  assert.deepEqual(calls.slice(-2), ["play", "pause"]);
});

test("the first frame is reported once even when playback restarts", () => {
  const { bind, calls, fire } = player();
  bind();
  fire("loadeddata");
  fire("playing");
  fire("playing");
  assert.deepEqual(calls, ["ready"]);
});

test("the poster stays until a playing video submits a frame", () => {
  const { bind, calls, fire, video } = player();
  let present;
  video.requestVideoFrameCallback = callback => { present = callback; return 1; };
  video.cancelVideoFrameCallback = () => {};
  bind();
  fire("loadeddata");
  fire("playing");
  assert.deepEqual(calls, []);
  present();
  assert.deepEqual(calls, ["ready"]);
});

test("a late frame from the previous swipe cannot reveal the shared player", () => {
  const { bind, calls, fire, video } = player();
  let present;
  video.requestVideoFrameCallback = callback => { present = callback; return 1; };
  video.cancelVideoFrameCallback = id => calls.push("cancel " + id);
  const first = bind();
  fire("loadeddata");
  first.abort();
  bind();
  present();
  assert.deepEqual(calls, ["pause", "cancel 1"]);
});

test("a dialog pauses playback and respects manual pause and backgrounding on close", async () => {
  const { bind, calls, fire, video } = player();
  const page = video.ownerDocument;
  function show(open) {
    page.querySelector = selector => open && selector === "dialog[open]";
    page.dispatchEvent(new Event("orbit:dialogchange"));
  }
  const { playback } = bind();
  fire("loadedmetadata");
  show(true);
  page.hidden = true;
  show(false);
  assert.equal(calls.filter(item => item === "play").length, 1);
  page.hidden = false;
  page.dispatchEvent(new Event("visibilitychange"));
  assert.equal(calls.at(-1), "play");
  await playback.setPlaying(false);
  show(true);
  show(false);
  assert.equal(calls.filter(item => item === "play").length, 2);
});
