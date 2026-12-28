import { expect, test, type Locator, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

const short = "At dawn, Lago di Braies.";
const caption = "At the edge of Lago di Braies, 5:42 a.m. The water held still for one frame before the wind came up. 👩🏽‍🎨"
  + "\n\nThe first thing I saw was a reflection. By the time I reached for the camera, the light had changed again.".repeat(12);
const preview = "A first look at the lake.";
const hero = (page: Page) => page.getByRole("article", { name: "Post by Mira" });
const read = (page: Page) => hero(page).getByRole("button", { name: "Read full caption" });

test.use({ viewport: { width: 402, height: 608 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });

async function setup(page: Page, baseURL: string, text: string, audience: "public" | "member" | "locked" = "public") {
  const origin = new URL(baseURL).origin;
  const profile = { profileId: "creator", username: "mira", displayName: "Mira" };
  const expires = Math.floor(Date.now() / 1000) + (audience === "member" ? 95 : 3600);
  const post = {
    postId: "lake", profileId: profile.profileId, locked: audience === "locked", status: "READY",
    visibility: audience === "public" ? "PUBLIC" : "MEMBERS", caption: text,
    publicPreview: audience === "locked" ? preview.repeat(6) : preview,
    createdAt: "2026-07-03T16:42:00Z", likeCount: 3, liked: false, mediaCount: 1,
    media: audience === "locked" ? [] : [{
      type: "IMAGE", url: origin + "/editorial/05.webp?Expires=" + expires, mediaId: "lake", position: 0,
    }],
  };
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const state = { release, reads: 0 };
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    if (["identitytoolkit.googleapis.com", "securetoken.googleapis.com"].includes(url.hostname)) return mockIdentity(route);
    const send = (json: unknown, status = 200) => route.fulfill({ headers: cors, json, status });
    if (request.method() === "OPTIONS") return send({});
    switch (url.pathname) {
      case "/me": return send({ status: "ready", user: viewer });
      case "/subscriptions/profile/creator": return send({ subscribed: true });
      case "/discover": return send({ posts: audience === "member" ? [] : [{ ...post, profile }] });
      case "/feed": return send({ posts: [{ ...post, profile }] });
      case "/profiles/mira/posts/lake":
        state.reads++;
        await hold;
        return send({ code: "POST_LOCKED", profileId: profile.profileId, visibility: "MEMBERS", publicPreview: preview }, 403);
      default: return route.abort();
    }
  });
  if (audience === "member") await login(page, "/");
  else await page.goto("/");
  await expect(hero(page)).toBeVisible();
  return state;
}

async function expectTapTarget(button: Locator) {
  await expect(button).toBeInViewport({ ratio: 0.99 });
  const box = await button.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect(box!.width).toBeGreaterThanOrEqual(44);
}

test("long Spotlight captions use whole words and a reader that survives rotation", async ({ page, baseURL }) => {
  await setup(page, baseURL!, caption);
  const post = hero(page);
  const reader = page.getByRole("dialog", { name: "Caption" });
  const full = reader.getByRole("region", { name: "Full caption" });
  const close = reader.getByRole("button", { name: "Close caption" });
  await expectTapTarget(read(page));
  const excerpt = await post.locator("p").first().innerText();
  expect(excerpt).toMatch(/^At the edge.*…$/u);
  expect(caption.replace(/\s+/gu, " ").startsWith(excerpt.slice(0, -1) + " ")).toBe(true);
  await read(page).tap();
  await expect(full).toHaveText(caption);
  for (const [width, height] of [[874, 292], [640, 220], [320, 568], [1440, 768], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await expect(full).toBeInViewport({ ratio: 0.99 });
    await full.focus();
    await page.keyboard.press("End");
    await expect.poll(() => full.evaluate(node => node.scrollTop > 0)).toBe(true);
    await expectTapTarget(close);
    await close.tap();
    await expect(reader).toHaveCount(0);
    await expect(read(page)).toBeFocused();
    await expectTapTarget(read(page));
    await expect(post.getByRole("group", { name: "Post actions" })).toBeInViewport({ ratio: 0.99 });
    await expect.poll(() => post.locator("p").first().evaluate(node => {
      const block = node.parentElement!;
      return getComputedStyle(node).overflow === "visible" && block.scrollHeight <= block.clientHeight + 1;
    })).toBe(true);
    await read(page).tap();
  }
  await page.keyboard.press("Escape");
  await expect(read(page)).toBeFocused();
});

test("a short caption keeps its hero text without a reader", async ({ page, baseURL }) => {
  await setup(page, baseURL!, short);
  await expect(hero(page).getByText(short)).toBeVisible();
  await expect(read(page)).toHaveCount(0);
});

test("unspaced emoji stay intact and the reader closes when its post becomes inactive", async ({ page, baseURL }) => {
  const emoji = "👩🏽‍🎨";
  await setup(page, baseURL!, emoji.repeat(120));
  await expect(read(page)).toBeVisible();
  await expect(hero(page).locator("p").first()).toHaveText(/^(?:👩🏽‍🎨)+…$/u);
  await read(page).tap();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  // A restored scroll position can change the frame even under a modal.
  const viewer = hero(page).locator("../..");
  await viewer.evaluate(node => node.scrollTo({ top: node.clientHeight, behavior: "instant" }));
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press("ArrowUp");
  await expect(read(page)).toBeVisible();
  await expect(dialog).toHaveCount(0);
});

test("a locked post offers only the creator's public preview", async ({ page, baseURL }) => {
  await setup(page, baseURL!, caption, "locked");
  await expect(read(page)).toHaveCount(0);
  await hero(page).getByRole("button", { name: "Read full preview" }).tap();
  await expect(page.getByRole("region", { name: "Full public preview" })).toHaveText(preview.repeat(6));
  await expect(page.getByText("At the edge")).toHaveCount(0);
});

for (const stalled of [false, true]) {
  test("a private reader closes on " + (stalled ? "expiry during renewal" : "a rejected renewal"), async ({ page, baseURL }) => {
    await page.clock.install();
    const state = await setup(page, baseURL!, caption, "member");
    try {
      await read(page).tap();
      await expect(page.getByRole("region", { name: "Full caption" })).toHaveText(caption);
      await page.clock.fastForward(88_000);
      await expect.poll(() => state.reads).toBe(1);
      if (stalled) await page.clock.fastForward(9_000);
      else state.release();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(hero(page).getByText(preview)).toBeVisible();
      await expect(page.getByText("At the edge")).toHaveCount(0);
      await expect(read(page)).toHaveCount(0);
    } finally {
      state.release();
    }
    await expect(hero(page).getByRole("heading", { name: "Members only" })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
}
