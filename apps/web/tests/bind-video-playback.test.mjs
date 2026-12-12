import assert from "node:assert/strict";
import test from "node:test";
import { bindVideoPlayback } from "../src/features/post-feed/bind-video-playback.ts";

function player() {
  const video = new EventTarget();
  const calls = [];
  video.duration = 60;
  video.videoWidth = 1280;
  video.videoHeight = 720;
  video.play = async () => calls.push("play");
  video.pause = () => calls.push("pause");
  const fire = type => video.dispatchEvent(new Event(type));
  const bind = (resume = null) => {
    const source = new AbortController();
    bindVideoPlayback(video, {
      signal: source.signal,
      resume,
      onDimensions: () => calls.push("dimensions"),
      onReady: () => calls.push("ready"),
    });
    return source;
  };
  return { bind, calls, fire, video };
}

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

test("the first frame is reported once even when playback restarts", () => {
  const { bind, calls, fire } = player();
  bind();
  fire("loadeddata");
  fire("playing");
  fire("playing");
  assert.deepEqual(calls, ["ready"]);
});
