import { expect, test, type Page } from "@playwright/test";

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

test("opens at fresh content, fits a long name and stops at a repeated cursor", async ({ page }) => {
  const reads = await mockDiscovery(page);
  await page.goto("/");
  const post = page.getByRole("article").first();
  await expect(post).toContainText(hero.caption);
  await expect.poll(() => reads.length).toBe(2);
  const follow = await post.getByRole("button", { name: "Follow" }).boundingBox();
  const actions = await post.getByRole("group", { name: "Post actions" }).boundingBox();
  expect(follow!.x + follow!.width).toBeLessThan(actions!.x);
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

test("a topic and the mobile creator search work during paging", async ({ page }) => {
  await mockDiscovery(page);
  await page.route("**/profiles/miareyes", route => route.fulfill({
    status: 404, json: {}, headers: { "access-control-allow-origin": "*" },
  }));
  await page.goto("/explore/?topic=Music");
  await expect(page.getByRole("link", { name: /@mileswest/ }).first()).toBeVisible();
  await page.getByRole("link", { name: "All posts" }).click();
  const input = page.getByRole("textbox", { name: "Search creators and posts" });
  await input.fill("miareyes");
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
