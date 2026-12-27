import { expect, test, type Page } from "@playwright/test";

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
  const signed = "https://media.example.test/hls/main.m3u8?Policy=example&Signature=test&Key-Pair-Id=key";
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
  const detail = { ...post, media: [{ ...thumbnail, sources: { hls: { url: signed } } }] };

  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    const headers = { "Access-Control-Allow-Origin": "*" };
    if (url.pathname === "/public/profiles/mira/posts") {
      return route.fulfill({ json: { posts: [post] }, headers });
    }
    if (url.pathname === "/public/profiles/mira/posts/video") {
      return route.fulfill({ json: { post: detail }, headers });
    }
    if (url.hostname !== "media.example.test") return route.abort();
    requests.push(url);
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
  expect(requests.some(url => url.pathname.endsWith("segment.m4s"))).toBe(true);
  for (const request of requests) {
    expect(request.searchParams.get("Signature")).toBe("test");
    expect(request.searchParams.get("Policy")).toBe("example");
    expect(request.searchParams.get("Key-Pair-Id")).toBe("key");
  }

  await page.getByRole("button", { name: "Unmute video" }).click();
  await expect(player).toHaveJSProperty("muted", false);
  const toggle = page.getByRole("button", { name: "Play or pause video" });
  await toggle.click();
  await expect(player).toHaveJSProperty("paused", true);
  await toggle.click();
  await expect(player).toHaveJSProperty("paused", false);
});
