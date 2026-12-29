import { expect, test, type Locator, type Page } from "./local-test";

const hero = {
  postId: "post_1", profileId: "p_test", caption: "A new post", mediaCount: 1,
  createdAt: "2026-01-01T00:00:00Z", likeCount: 8, liked: false, saved: false,
  profile: {
    profileId: "p_test", username: "test-gallery", displayName: "A very long artist name on a phone-sized screen",
  },
  media: [{ type: "IMAGE", url: "/editorial/05.webp", mediaId: "m_test", position: 0 }],
};

async function mockDiscovery(page: Page, empty = false) {
  const cursors: string[] = [];
  await page.route("**/discover*", async route => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor") ?? "";
    cursors.push(cursor);
    await route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      json: { posts: empty && !cursor ? [] : [hero], nextCursor: "next" },
    });
  });
  return cursors;
}

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test.beforeEach(async ({ page }) => {
  await page.route("**/public/profiles/test-gallery/posts/post_1", route => route.fulfill({
    headers: { "access-control-allow-origin": "*" }, json: { post: hero },
  }));
});

async function expectPhoto(photos: Locator, number: number) {
  await expect(photos).toHaveAccessibleDescription(`Photo ${number} of 3`);
  await expect(photos.locator('img[fetchpriority="high"]')).toHaveCount(1);
  await expect(photos.locator('[aria-hidden="false"] img')).toHaveAttribute("fetchpriority", "high");
  // A stale counter can look right even when WebKit restores a different
  // scroll offset. Verify the actual snap target reaches the visible frame.
  await expect.poll(() => photos.evaluate((node, index) => {
    const slide = node.children[index];
    if (!slide || !node.clientWidth) return Infinity;
    return Math.abs(slide.getBoundingClientRect().left - node.getBoundingClientRect().left);
  }, number - 1)).toBeLessThanOrEqual(1);
}

test("photo sets have keyboard navigation, position feedback and a stable selection on rotation", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/discover*", route => route.fulfill({
    headers: { "access-control-allow-origin": "*" }, json: { posts: [] },
  }));
  await page.goto("/?post=orbit-1");
  const photos = page.getByRole("group", { name: "Photo set" });
  await photos.focus();
  await expect(photos).toBeFocused();
  await expectPhoto(photos, 1);
  await page.keyboard.press("ArrowRight");
  await expectPhoto(photos, 2);
  await page.setViewportSize({ width: 844, height: 390 });
  await expectPhoto(photos, 2);
  await page.setViewportSize({ width: 390, height: 844 });
  await expectPhoto(photos, 2);
  await page.keyboard.press("End");
  await expectPhoto(photos, 3);
  await page.keyboard.press("ArrowLeft");
  await expectPhoto(photos, 2);
  await page.keyboard.press("Home");
  await expectPhoto(photos, 1);
});

test("a key on the first frame of a photo set moves to the requested image", async ({ page }) => {
  await mockDiscovery(page);
  // A fast return from another route can deliver input before ResizeObserver
  // reports the first width. Don't wait for Playwright's layout stability check.
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      const group = document.querySelector<HTMLElement>('article [aria-label="Photo set"]');
      if (!group || group.closest("[inert]")) return;
      group.focus();
      const key = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "ArrowRight" });
      if (!group.dispatchEvent(key)) observer.disconnect();
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  await page.goto("/?post=orbit-1");
  const photos = page.getByRole("group", { name: "Photo set" });
  await expectPhoto(photos, 2);
});

test("two quick next taps advance twice even during smooth photo scrolling", async ({ page }) => {
  // Small touch screens use swipes. Tablets display the Next button.
  await page.setViewportSize({ width: 1024, height: 768 });
  await mockDiscovery(page);
  await page.goto("/?post=orbit-1");
  const photos = page.getByRole("group", { name: "Photo set" });
  await expect(photos).toHaveAccessibleDescription("Photo 1 of 3");
  const next = page.getByRole("button", { name: "Next item", exact: true });
  await next.tap({ timeout: 4000 });
  await next.tap({ timeout: 4000 });
  await expectPhoto(photos, 3);
});

test("Spotlight, Contents and Explore display the public preview of a locked post", async ({ page }) => {
  const publicPreview = "A contact sheet and the three exposures that made the cut.";
  const post = {
    ...hero, visibility: "MEMBERS", locked: true, publicPreview,
    caption: "This stale private caption must stay hidden", media: [],
  };
  await page.route("**/discover*", route => route.fulfill({
    headers: { "access-control-allow-origin": "*" }, json: { posts: [post] },
  }));
  await page.goto("/");
  const card = page.getByRole("article").first();
  await expect(card.getByText(publicPreview)).toBeVisible();
  await expect(card).not.toContainText(post.caption);
  await page.getByRole("button", { name: "Open contents" }).click();
  await expect(page.getByRole("dialog")).toContainText(publicPreview);
  await expect(page.getByRole("dialog")).not.toContainText(post.caption);
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Explore", exact: true }).click();
  await expect(page.getByRole("link", { name: /Members only · A contact sheet/ })).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText(post.caption);
});

test("opens at fresh content, fits a long name and stops at a repeated cursor", async ({ page }) => {
  const reads = await mockDiscovery(page);
  await page.goto("/");
  const post = page.getByRole("article").first();
  await expect(post).toContainText(hero.caption);
  await expect.poll(() => reads.length).toBe(2);
  const follow = await post.getByRole("button", { name: "Follow" }).boundingBox();
  const actions = await post.getByRole("group", { name: "Post actions" }).boundingBox();
  expect(follow!.y + follow!.height).toBeLessThan(actions!.y);
  expect(actions!.width).toBeGreaterThan(300);
  expect(actions!.y + actions!.height).toBeLessThanOrEqual(844 - 60);
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("article", { name: "Post by Mia Reyes" })).toBeInViewport({ ratio: 0.95 });
  expect(reads).toEqual(["", "next"]);
});

test("an empty cursor page advances on request", async ({ page }) => {
  const reads = await mockDiscovery(page, true);
  await page.goto("/");
  await page.getByRole("button", { name: "Load more posts" }).click();
  await expect(page.getByRole("article").first()).toContainText(hero.caption);
  expect(reads).toEqual(["", "next"]);
});

test("an in-flight scroll settles on a whole card when the leading post disappears", async ({ page }) => {
  await mockDiscovery(page);
  let release!: () => void;
  const removed = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/public/profiles/test-gallery/posts/post_1", async route => {
    await removed;
    await route.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" }, json: {} });
  });
  await page.goto("/");
  await expect(page.getByRole("article").first()).toContainText(hero.caption);
  await expect(page.getByRole("button", { name: "Next post" })).toBeEnabled();
  await page.keyboard.press("ArrowDown");
  await page.waitForFunction(() => {
    const viewer = document.querySelector("article")?.parentElement?.parentElement;
    return viewer && viewer.scrollTop > 3;
  });
  release();
  await expect(page.getByText(hero.caption)).toHaveCount(0);
  const active = page.getByRole("article").first();
  await expect(active).toBeInViewport({ ratio: 0.99 });
  await expect(page.getByRole("progressbar", { name: "Post position", includeHidden: true }))
    .toHaveAttribute("max", "15");
});

test("a topic and the mobile creator search work during paging", async ({ page }) => {
  await mockDiscovery(page);
  await page.route("**/profiles/miareyes", route => route.fulfill({
    status: 404, json: {}, headers: { "access-control-allow-origin": "*" },
  }));
  await page.goto("/explore/?topic=Music");
  await expect(page.getByRole("link", { name: /@mileswest/ }).first()).toBeVisible();
  const all = page.getByRole("link", { name: "All posts" });
  await all.click();
  await expect(all).toHaveAttribute("aria-current", "page");
  const input = page.getByRole("textbox", { name: "Search creators and posts" });
  await input.fill("miareyes");
  await input.press("Enter");
  await expect(input).not.toBeFocused();
  await expect(page).toHaveURL(/q=miareyes/);
  expect((await input.boundingBox())!.width).toBeGreaterThan(150);
  await page.getByRole("link", { name: "Mia Reyes @miareyes" }).click();
  await expect(page.getByRole("heading", { name: "Mia Reyes" })).toBeVisible();
  const follow = page.getByRole("button", { name: "Follow", exact: true });
  await follow.click();
  await expect(page.getByRole("button", { name: "Following", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.goto("/?tab=following");
  await expect(page.getByRole("article", { name: "Post by Mia Reyes" })).toBeInViewport({ ratio: 0.95 });
});

test("the original clip plays only in view and responds to a tap", async ({ page }) => {
  await page.route("**/discover*", route => route.fulfill({
    headers: { "access-control-allow-origin": "*" }, json: { posts: [] },
  }));
  await page.goto("/?post=orbit-motion");
  const video = page.getByRole("article", { name: "Post by Nia James" }).locator("video");
  await expect.poll(() => video.evaluate(node => (node as HTMLVideoElement).currentTime)).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Pause clip" }).click();
  await expect(video).toHaveJSProperty("paused", true);
  await page.getByRole("button", { name: "Play clip" }).click();
  await expect(video).toHaveJSProperty("paused", false);
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("article", { name: "Post by Mia Reyes" })).toBeInViewport({ ratio: .95 });
  await expect(page.locator("article video")).toHaveCount(0);
});

test("rotation keeps the playing post and all phone controls in view", async ({ page }) => {
  await page.route("**/discover*", route => route.fulfill({
    headers: { "access-control-allow-origin": "*" }, json: { posts: [] },
  }));
  await page.goto("/");
  await expect(page.getByRole("article").first()).toBeVisible();
  await page.keyboard.press("ArrowDown");
  const post = page.getByRole("article", { name: "Post by Nia James" });
  const video = post.locator("video");
  await expect(video).toHaveJSProperty("paused", false);
  for (const [width, height] of [[932, 341], [667, 305], [390, 766]]) {
    await page.setViewportSize({ width, height });
    await expect(post).toBeInViewport({ ratio: 0.97 });
    await expect(video).toHaveJSProperty("paused", false);
    await expect(post.getByRole("button", { name: "Like post" })).toBeInViewport({ ratio: 1 });
    await expect(post.getByRole("button", { name: "More options" })).toBeInViewport({ ratio: 1 });
    const nav = page.getByRole("navigation", { name: "Mobile" });
    await expect(nav.getByRole("button", { name: "More" })).toBeInViewport({ ratio: 1 });
  }
});

test("reduced motion keeps the original video paused until explicitly played", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/discover*", route => route.fulfill({
    headers: { "access-control-allow-origin": "*" }, json: { posts: [] },
  }));
  await page.goto("/?post=orbit-motion");
  const play = page.getByRole("button", { name: "Play clip" });
  const video = page.getByRole("article", { name: "Post by Nia James" }).locator("video");
  await expect(page.getByRole("article").getByRole("button", { name: "Follow" })).toBeEnabled();
  await expect(video).toHaveJSProperty("paused", true);
  await play.tap();
  await expect(video).toHaveJSProperty("paused", false);
});

test("a failed discovery request recovers on explicit retry without a refresh loop", async ({ page }) => {
  let attempts = 0;
  await page.route("**/discover*", route => route.fulfill({
    headers: { "access-control-allow-origin": "*" },
    status: ++attempts === 1 ? 503 : 200, json: { posts: [hero] },
  }));
  await page.goto("/");
  const retry = page.getByRole("button", { name: "Retry live feed" });
  await expect(retry).toBeVisible();
  expect(attempts).toBe(1);
  await retry.tap();
  await expect(page.getByRole("article").first()).toContainText(hero.caption);
  await expect(retry).toHaveCount(0);
  expect(attempts).toBe(2);
});

test("Spotlight contents can skip posts and pause a playing clip while browsing", async ({ page }) => {
  await page.route("**/discover*", route => route.fulfill({
    headers: { "access-control-allow-origin": "*" }, json: { posts: [] },
  }));
  await page.goto("/?post=orbit-motion");
  const video = page.getByRole("article").locator("video");
  const contents = page.getByRole("button", { name: "Open contents" });
  await expect(video).toHaveJSProperty("paused", false);
  await contents.tap();
  await expect(video).toHaveJSProperty("paused", true);
  const dialog = page.getByRole("dialog", { name: "Contents" });
  await expect(dialog.locator('[aria-current="true"]')).toContainText("Nia James");
  await page.keyboard.press("Escape");
  await expect(video).toHaveJSProperty("paused", false);
  await contents.tap();
  await page.getByRole("button", { name: "Next contents page" }).tap();
  await dialog.getByRole("button", { name: /Kai Ellis/ }).tap();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("article", {name: "Post by Kai Ellis"})).toBeInViewport({ratio:.98});
  await expect(page.getByRole("article")).toContainText("First ones in the water");
  await contents.tap();
  await expect(dialog.locator('[aria-current="true"]')).toContainText("Kai Ellis");
});
