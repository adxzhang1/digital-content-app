import { expect, test, type Locator, type Page } from "@playwright/test";

test.use({ hasTouch: true });

async function bounds(locator: Locator) {
  await expect(locator).toBeVisible();
  return (await locator.boundingBox())!;
}

async function checkLayout(page: Page, home: boolean) {
  for (const [width, height] of [[1280, 800], [390, 844], [320, 568], [568, 320], [844, 390]]) {
    await page.setViewportSize({ width, height });
    const track = await bounds(page.getByRole("slider", { name: "Seek video" }));
    const actions = await bounds(page.getByRole("group", { name: "Post actions" }));
    const text = page.getByText("Playback test", { exact: true });
    const caption = await bounds(text);
    const status = await bounds(page.getByRole("button", { name: "Unmute video" }).locator(".."));
    const fit = await bounds(page.getByRole("button", { name: home ? "Fit to frame" : "Fill screen" }));
    expect(status.x + status.width).toBeLessThan(fit.x);
    expect(track.x).toBeGreaterThanOrEqual(0);
    expect(track.x + track.width).toBeLessThanOrEqual(width);
    expect(track.y + track.height).toBeLessThanOrEqual(height);
    for (const other of [actions, caption]) {
      const separate = track.y >= other.y + other.height || track.y + track.height <= other.y ||
        track.x + track.width <= other.x || track.x >= other.x + other.width;
      expect(separate, `Track clear of text and actions at ${width}×${height}`).toBe(true);
    }
  }
}

// Record a short, silent fragmented MP4 locally. No fixture downloads, signing
// keys, storage requests or transcoding jobs are needed to exercise hls.js.
async function testVideo(page: Page) {
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 180;
    canvas.height = 320;
    const context = canvas.getContext("2d")!;
    const stream = canvas.captureStream(12);
    const recorder = new MediaRecorder(stream, {
      mimeType: 'video/mp4;codecs="avc1.42001E"',
      videoBitsPerSecond: 125_000,
    });
    const chunks: Blob[] = [];
    recorder.ondataavailable = event => chunks.push(event.data);
    const done = new Promise<void>((resolve, reject) => {
      recorder.onstop = () => resolve();
      recorder.onerror = () => reject(new Error("Video fixture recording failed"));
    });
    recorder.start(500);
    for (let frame = 0; frame < 24; frame++) {
      context.fillStyle = "#4d2267";
      context.fillRect(0, 0, 180, 320);
      context.fillStyle = "#ff5278";
      context.fillRect(0, 0, frame * 6, 320);
      await new Promise(resolve => setTimeout(resolve, 84));
    }
    recorder.stop();
    await done;
    stream.getTracks().forEach(track => track.stop());
    return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
  });
  const video = Buffer.from(bytes);
  const start = video.indexOf("moof") - 4;
  expect(start).toBeGreaterThan(0);
  return { init: video.subarray(0, start), segment: video.subarray(start) };
}

test("video playback requests signed HLS resources and supports sound and transport controls", async ({
  page, browserName, baseURL,
}) => {
  const supported = browserName === "chromium" && await page.evaluate(() =>
    "MediaRecorder" in window && MediaRecorder.isTypeSupported('video/mp4;codecs="avc1.42001E"'),
  );
  test.skip(!supported, "The synthetic stream requires Chromium with fragmented MP4 recording.");
  const video = await testVideo(page);
  const origin = new URL(baseURL!).origin;
  let signature = "test";
  let renewals = 0;
  const requests: URL[] = [];
  const thumbnail = { mediaId: "media", type: "VIDEO", position: 0, url: "/editorial/01.webp" };
  const post = {
    postId: "video",
    profileId: "creator",
    status: "READY",
    visibility: "PUBLIC",
    locked: false,
    caption: "Playback test",
    createdAt: "2026-06-21T14:26:38Z",
    mediaCount: 1,
    likeCount: 0,
    thumbnail,
  };
  const detail = () => {
    const url = `https://media.example.test/hls/main.m3u8?Policy=example&Signature=${signature}&Key-Pair-Id=key`;
    return { ...post, media: [{ ...thumbnail, sources: { hls: { url } } }] };
  };

  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    const headers = { "Access-Control-Allow-Origin": "*" };
    if (url.pathname === "/discover") {
      const profile = { profileId: "creator", username: "mira", displayName: "Mira Chen" };
      return route.fulfill({ json: { posts: [{ ...detail(), profile }] }, headers });
    }
    if (url.pathname === "/public/profiles/mira/posts") {
      return route.fulfill({ json: { posts: [post] }, headers });
    }
    if (url.pathname === "/public/profiles/mira/posts/video") {
      if (signature === "renewed") renewals++;
      return route.fulfill({ json: { post: detail() }, headers });
    }
    if (url.hostname !== "media.example.test") return route.abort();
    requests.push(url);
    // Expire the credential after loading the manifest and initialization
    // segment. The player should refresh once and retry just this fragment.
    if (url.pathname.endsWith("segment.m4s") && url.searchParams.get("Signature") === "test") {
      signature = "renewed";
      return route.fulfill({ status: 403, headers });
    }
    if (url.pathname.endsWith(".m3u8")) {
      return route.fulfill({
        headers,
        contentType: "application/vnd.apple.mpegurl",
        body: [
          "#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-PLAYLIST-TYPE:VOD", "#EXT-X-TARGETDURATION:3",
          '#EXT-X-MAP:URI="init.mp4"', "#EXTINF:2.5,", "segment.m4s", "#EXT-X-ENDLIST", "",
        ].join("\n"),
      });
    }
    return route.fulfill({
      headers,
      contentType: "video/mp4",
      body: url.pathname.endsWith("init.mp4") ? video.init : video.segment,
    });
  });

  await page.goto("/profiles/mira/posts/video/");
  const player = page.locator("video");
  await expect.poll(() => player.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0);
  await expect(player).toHaveJSProperty("muted", true);
  expect(renewals).toBe(1);
  expect(requests.filter(url => url.pathname.endsWith(".m3u8"))).toHaveLength(1);
  expect(requests.filter(url => url.pathname.endsWith("segment.m4s"))
    .map(url => url.searchParams.get("Signature"))).toEqual(["test", "renewed"]);
  for (const request of requests) {
    if (!request.pathname.endsWith("segment.m4s")) expect(request.searchParams.get("Signature")).toBe("test");
    expect(request.searchParams.get("Policy")).toBe("example");
    expect(request.searchParams.get("Key-Pair-Id")).toBe("key");
  }

  await page.getByRole("button", { name: "Unmute video" }).click();
  await expect(player).toHaveJSProperty("muted", false);
  await page.getByRole("button", { name: "Mute video", exact: true }).click();
  await expect(player).toHaveJSProperty("muted", true);
  const play = page.getByRole("button", { name: "Play video", exact: true });
  const pause = page.getByRole("button", { name: "Pause video", exact: true });
  await pause.click();
  await expect(player).toHaveJSProperty("paused", true);
  const seek = page.getByRole("slider", { name: "Seek video" });
  const position = () => player.evaluate((element: HTMLVideoElement) => element.currentTime / element.duration);
  await seek.press("Home");
  await expect.poll(position).toBeCloseTo(0);
  await seek.press("ArrowRight");
  await expect.poll(position).toBeCloseTo(.1);
  const bar = await bounds(seek);
  await page.mouse.move(bar.x + bar.width * .1, bar.y + bar.height / 2);
  await page.mouse.down();
  await page.mouse.move(bar.x + bar.width * .6, bar.y + bar.height / 2, { steps: 8 });
  await expect(seek).toHaveAttribute("aria-valuetext", /^0:01 of 0:0[2-3]/);
  expect(await position()).toBeCloseTo(.1);
  await page.mouse.up();
  await expect.poll(position).toBeCloseTo(.6, 1);
  await expect(player).toHaveJSProperty("paused", true);
  await play.click();
  await expect(player).toHaveJSProperty("paused", false);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(player).toHaveJSProperty("paused", true);
  await checkLayout(page, false);
  await page.setViewportSize({ width: 390, height: 844 });
  const mobile = await bounds(seek);
  await page.touchscreen.tap(mobile.x + mobile.width / 4, mobile.y + mobile.height / 2);
  await expect.poll(position).toBeCloseTo(.25, 1);
  const touch = await page.context().newCDPSession(page);
  const touchPoints = (ratio: number) => [{ x: mobile.x + mobile.width * ratio, y: mobile.y + mobile.height / 2 }];
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: touchPoints(.2) });
  await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: touchPoints(.8) });
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await touch.detach();
  await expect.poll(position).toBeCloseTo(.8, 1);
  await expect(player).toHaveJSProperty("paused", true);

  await page.goto("/?post=video");
  await expect(seek).toBeVisible();
  await expect(play).toBeVisible();
  await expect(player).toHaveJSProperty("paused", true);
  await checkLayout(page, true);
  await play.click();
  await expect(player).toHaveJSProperty("paused", false);
});
