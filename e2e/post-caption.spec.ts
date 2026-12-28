import { expect, test, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

test.use({ viewport: { width: 874, height: 292 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });

const caption = "The first marks are always the most interesting. I worked in indigo and cadmium orange before blocking in the long shadows.";
const summaryText = "An outdated summary that must stay out of the viewer.";
const more = (page: Page) => page.getByRole("button", { name: "Read full caption" });

async function fixture(page: Page, baseURL: string, username = "jules") {
  const origin = new URL(baseURL).origin;
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const state = {
    path: "/profiles/" + username + "/posts/painting/",
    caption, expires: 0, details: 0, hold: false, denied: false, release,
    members: false, neighbors: 0, otherDetails: 0,
  };
  const profile = { profileId: "creator", username, displayName: "Jules", bio: "", counts: { posts: 1, likes: "92" } };
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    if (["identitytoolkit.googleapis.com", "securetoken.googleapis.com"].includes(url.hostname)) {
      return mockIdentity(route);
    }
    const send = (json: unknown, status = 200) => route.fulfill({ headers: cors, status, json });
    if (request.method() === "OPTIONS") return send({});
    if (url.pathname === "/me") return send({ status: "ready", user: viewer });
    if (url.pathname === "/feed" || url.pathname === "/discover") return send({ posts: [] });
    if (url.pathname === "/posts/painting/comments") return send({ comments: [{
      commentId: "c", username, displayName: "Jules", body: "Private discussion", createdAt: "2026-12-27T12:00:00.000Z",
    }], commentCount: 1 });
    if (url.pathname === "/subscriptions/profile/creator") return send({ subscribed: !state.denied });
    const path = url.pathname.replace(/^\/public/, "");
    if (path === "/profiles/" + username) return send({ profile });
    const media = ["06", "15"].map((id, position) => ({
      mediaId: "m" + id, type: "IMAGE", position,
      url: origin + "/editorial/" + id + ".webp" + (state.expires ? "?Expires=" + state.expires : ""),
    }));
    const post = {
      postId: "painting", profileId: profile.profileId, caption: state.caption, mediaCount: 2,
      status: "READY", locked: false, visibility: state.members ? "MEMBERS" : request.headers().authorization ? "FOLLOWERS" : "PUBLIC",
      createdAt: "2026-12-27T12:00:00.000Z", liked: false, saved: false, likeCount: 92,
    };
    if (path === "/profiles/" + username + "/posts") {
      if (state.members && !request.headers().authorization) {
        return send({ posts: [{ ...post, locked: true, caption: "", thumbnail: null, membershipPlan: null }] });
      }
      return send({ posts: Array.from({ length: state.neighbors + 1 }, (_, index) => ({
        ...post, postId: index ? "neighbor" + index : post.postId, caption: summaryText, thumbnail: media[0],
      })) });
    }
    if (path.includes("/posts/neighbor")) state.otherDetails++;
    if (path === state.path.slice(0, -1)) {
      state.details++;
      if (state.hold) await wait;
      if (state.denied) return send({
        code: "POST_LOCKED", visibility: "FOLLOWERS", profileId: profile.profileId, publicPreview: "Public introduction",
      }, 403);
      return send({ post: { ...post, media } });
    }
    return route.abort();
  });
  return state;
}

async function expectControls(page: Page) {
  for (const name of ["Close post", "Fill screen", "Like post", "Comments", "Save post", "Share post", "More options"]) {
    await expect(page.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
  }
  expect(await page.locator("footer").evaluate(node => node.scrollHeight - node.clientHeight)).toBe(0);
}

test("short landscape shows complete excerpt lines and a full-caption dialog that survives keyboard use", async ({ page, baseURL }) => {
  const api = await fixture(page, baseURL!);
  await page.goto(api.path);
  await expect(more(page)).toBeInViewport({ ratio: 1 });
  await expectControls(page);
  await expect(page.getByRole("button", { name: "Next item" })).toBeInViewport({ ratio: 1 });
  const excerpt = page.getByText(caption, { exact: true });
  const lines = await excerpt.evaluate(node => node.parentElement!.clientHeight / parseFloat(getComputedStyle(node).lineHeight));
  expect(lines).toBeCloseTo(2, 1);
  await more(page).focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Caption" });
  await expect(dialog.getByRole("region", { name: "Full caption" })).toHaveText(caption);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(more(page)).toBeFocused();
  await expect(page).toHaveURL(api.path);
  await page.setViewportSize({ width: 402, height: 764 });
  await expect(more(page)).toHaveCount(0);
  await expect(excerpt).toBeInViewport({ ratio: 1 });
  await expectControls(page);
  expect(api.details).toBe(1);
});

test("long text and handles leave all controls available on short phones and allow keyboard scrolling", async ({ page, baseURL }) => {
  const api = await fixture(page, baseURL!, "a".repeat(32));
  api.caption = "First line.\n" + ("The paint was still wet. ".repeat(55)) + "x".repeat(260) + "\nLast line.";
  await page.goto(api.path);
  for (const [width, height] of [[320, 568], [640, 220], [874, 292]]) {
    await page.setViewportSize({ width, height });
    await expect(more(page)).toBeInViewport({ ratio: 1 });
    await expectControls(page);
  }
  await more(page).tap();
  const region = page.getByRole("region", { name: "Full caption" });
  const close = page.getByRole("button", { name: "Close caption" });
  await expect(region).toHaveText(api.caption);
  await expect(close).toBeInViewport({ ratio: 1 });
  await region.focus();
  await page.keyboard.press("End");
  await expect.poll(() => region.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeLessThan(2);
  expect(await region.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
  await expect(close).toBeInViewport({ ratio: 1 });
  await page.touchscreen.tap(2, 2);
  await expect(region).toHaveCount(0);
  await expectControls(page);
});

test("an unverified summary cannot reveal a caption while awaiting a locked detail", async ({ page, baseURL }) => {
  const api = await fixture(page, baseURL!);
  api.hold = true;
  api.denied = true;
  await login(page, api.path);
  await expect.poll(() => api.details).toBe(1);
  await expect(page.getByText(summaryText)).toHaveCount(0);
  await expect(more(page)).toHaveCount(0);
  api.release();
  await expect(page.getByText("Public introduction")).toBeVisible();
  await expect(page.getByText(summaryText)).toHaveCount(0);
  await expect(page.getByText(caption)).toHaveCount(0);
  await expect(more(page)).toHaveCount(0);
});

test("a stalled renewal cannot leave an expired caption open or revive it on denial", async ({ page, baseURL }) => {
  const api = await fixture(page, baseURL!);
  await page.clock.install();
  api.expires = Math.floor(Date.now() / 1000) + 95;
  await login(page, api.path);
  await more(page).tap();
  await expect(page.getByRole("dialog")).toContainText(caption);
  api.hold = true;
  api.denied = true;
  // Simulate waking a suspended tab shortly before its grant expires.
  // Cross that deadline while still inside the 12-second request timeout.
  await page.clock.fastForward(89_000);
  await expect.poll(() => api.details).toBe(2);
  await page.clock.fastForward(8_000);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText(caption)).toHaveCount(0);
  await expect(more(page)).toHaveCount(0);
  await expect(page.locator("img[src*='Expires=']")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Comments" })).toHaveCount(0);
  api.release();
  await expect(page.getByText("Public introduction")).toBeVisible();
  await expect(page.getByText(caption)).toHaveCount(0);
});

test("expired member photos and a discussion vanish until a stalled renewal succeeds", async ({ page, baseURL }) => {
  const api = await fixture(page, baseURL!);
  await page.clock.install();
  api.members = true;
  api.neighbors = 20;
  api.expires = Math.floor(Date.now() / 1000) + 95;
  await login(page, api.path);
  await page.getByRole("button", { name: "Comments" }).tap();
  const discussion = page.getByRole("dialog", { name: "Comments" });
  await expect(discussion).toContainText("Private discussion");
  await discussion.getByRole("textbox").fill("Unsent reply");
  const photos = page.locator("img[src*='Expires=']");
  await expect(photos.first()).toBeVisible();
  api.hold = true;
  api.expires += 3600;
  await page.clock.fastForward(89_000);
  await expect.poll(() => api.details).toBe(2);
  await page.clock.fastForward(8_000);
  await expect(discussion).toHaveCount(0);
  await expect(photos).toHaveCount(0);
  await expect(page.getByText(caption)).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Post actions" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Close post" })).toBeVisible();
  api.release();
  await expect(page.locator("img[src*='Expires=" + api.expires + "']").first()).toBeVisible();
  await expect(discussion).toHaveCount(0);
  await page.getByRole("button", { name: "Comments" }).tap();
  await expect(discussion.getByRole("textbox")).toHaveValue("");
  expect(api.details).toBe(2);
  expect(api.otherDetails).toBe(0);
});

test("a timely renewal keeps the caption open past the original deadline", async ({ page, baseURL }) => {
  const api = await fixture(page, baseURL!);
  await page.clock.install();
  api.members = true;
  api.neighbors = 2;
  api.expires = Math.floor(Date.now() / 1000) + 95;
  await login(page, api.path);
  await more(page).tap();
  const dialog = page.getByRole("dialog", { name: "Caption" });
  await expect(dialog).toContainText(caption);
  const previews = page.locator('[aria-label="Post feed"] > [inert] img');
  await expect(previews).toHaveCount(2);
  api.expires += 3600;
  api.caption += " The new layer is dry.";
  await page.clock.fastForward(40_000);
  await expect(dialog).toContainText(api.caption);
  await page.clock.fastForward(60_000);
  await expect(dialog).toContainText(api.caption);
  await expect(page.locator("img[src*='Expires=']").first()).toBeVisible();
  await expect(previews).toHaveCount(0);
  expect(api.otherDetails).toBe(0);
  expect(api.details).toBe(2);
});

test("a protected thumbnail expires even if the first detail request stalls", async ({ page, baseURL }) => {
  const api = await fixture(page, baseURL!);
  await page.clock.install();
  api.members = true;
  api.hold = true;
  api.expires = Math.floor(Date.now() / 1000) + 6;
  await login(page, api.path);
  const photos = page.locator("img[src*='Expires=']");
  await expect(photos.first()).toBeVisible();
  await expect.poll(() => api.details).toBe(1);
  await page.clock.fastForward(8_000);
  await expect(photos).toHaveCount(0);
  await expect(page.getByText(summaryText)).toHaveCount(0);
  expect(api.details).toBe(1);
  api.expires += 3600;
  api.release();
  await expect(more(page)).toBeVisible();
  await expect(photos.first()).toBeVisible();
});

test("a member renewal cannot restore a private post after sign-out in another tab", async ({ page, baseURL }) => {
  const api = await fixture(page, baseURL!);
  await page.clock.install();
  api.members = true;
  api.expires = Math.floor(Date.now() / 1000) + 95;
  await login(page, api.path);
  await more(page).tap();
  await expect(page.getByRole("dialog")).toContainText(caption);
  api.hold = true;
  api.expires += 3600;
  await page.clock.fastForward(40_000);
  await expect.poll(() => api.details).toBe(2);
  const other = await page.context().newPage();
  await fixture(other, baseURL!);
  await other.goto("/");
  await other.getByRole("button", { name: "More", exact: true }).tap();
  await other.getByRole("button", { name: "Sign out" }).tap();
  await page.bringToFront();
  const lock = page.getByRole("heading", { name: "Members only" });
  await expect(lock).toBeVisible();
  api.release();
  await page.clock.fastForward(60_000);
  await expect(lock).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText(caption)).toHaveCount(0);
  await expect(page.locator("img[src*='Expires=']")).toHaveCount(0);
});
