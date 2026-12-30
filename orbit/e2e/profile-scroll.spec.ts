import { expect, test, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

test.use({ viewport: { width: 402, height: 715 }, hasTouch: true, isMobile: true });

async function mockPosts(page: Page, baseURL: string | undefined, count: number) {
  const origin = new URL(baseURL!).origin;
  const profile = {
    profileId: "artist", username: "jules", displayName: "Jules", counts: { posts: count, likes: "3" },
  };
  const posts = Array.from({ length: count }, (_, index) => ({
    postId: "p" + index, profileId: profile.profileId, visibility: "FOLLOWERS", locked: false,
    status: "READY", mediaCount: 1, likeCount: 0, caption: "Studio " + index, createdAt: "2026-12-01T00:00:00Z",
    thumbnail: { mediaId: "photo" + index, position: 0, type: "IMAGE", url: "/editorial/0" + (index + 1) + ".webp" },
  }));
  await page.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    if (["identitytoolkit.googleapis.com", "securetoken.googleapis.com"].includes(url.hostname)) return mockIdentity(route);
    const send = (json: unknown) => route.fulfill({ json, headers: cors });
    if (request.method() === "OPTIONS") return send({});
    if (url.pathname === "/me") return send({ status: "ready", user: viewer });
    if (url.pathname === "/profiles/jules") return send({ profile });
    if (url.pathname === "/subscriptions/profile/artist") return send({ subscribed: true });
    if (url.pathname === "/billing/creators/artist") return send({ enabled: false });
    if (url.pathname === "/profiles/jules/posts") return send({ posts });
    if (url.pathname.endsWith("/saved")) return send({ saved: false });
    if (url.pathname.endsWith("/comments") && request.method() === "GET") return send({ comments: [], commentCount: 0 });
    const post = posts.find(item => url.pathname === "/profiles/jules/posts/" + item.postId);
    if (post) return send({ post: { ...post, media: [post.thumbnail], liked: false } });
    return route.abort();
  });
}

for (const { post, width, height, keyboardHeight, pan } of [
  { post: 0, width: 402, height: 715, keyboardHeight: 400, pan: 475 },
  { post: 2, width: 874, height: 293, keyboardHeight: 208, pan: 190 },
]) {
  test("a keyboard pan keeps the comment draft and scroll anchor on post " + (post + 1), async ({ page, baseURL }) => {
    await mockPosts(page, baseURL, post + 2);
    await page.setViewportSize({ width, height });
    const path = "/profiles/jules/posts/p" + post + "/";
    await login(page, path);
    const rows = page.locator('[aria-label="Post feed"] > div');
    await expect(rows).toHaveCount(post + 2);
    await page.getByRole("button", { name: "Comments" }).tap();
    const sheet = page.getByRole("dialog", { name: "Comments" });
    const input = sheet.getByRole("textbox", { name: "Add a comment" });
    await input.tap();
    await input.fill("Keep this draft");
    // Safari moves the layout viewport as well as the visual viewport when
    // focusing a bottom sheet. Chrome mobile emulation has no soft keyboard.
    await page.evaluate(({ keyboardHeight, pan }) => {
      const viewport = window.visualViewport!;
      Object.defineProperty(viewport, "height", {
        configurable: true, get: () => Math.max(80, window.innerHeight - keyboardHeight),
      });
      viewport.dispatchEvent(new Event("resize"));
      window.scrollBy({ top: pan, behavior: "instant" });
    }, { keyboardHeight, pan });
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan((post + 0.55) * height);
    await expect(input).toHaveValue("Keep this draft");
    await expect(page).toHaveURL(path);
    const rotated = width > height ? { width: 402, height: 715 } : { width: 874, height: 402 };
    await page.setViewportSize(rotated);
    await expect(input).not.toBeFocused();
    // The keyboard dismissed, but Safari kept its panned document behind
    // the still-open dialog and did not restore the visual viewport height.
    await page.evaluate(index => {
      window.scrollTo({ top: (index + 1) * window.innerHeight, behavior: "instant" });
    }, post);
    await expect(rows.nth(post)).toBeInViewport({ ratio: 0.99 });
    await expect(input).toHaveValue("Keep this draft");
    await expect(page).toHaveURL(path);
    await sheet.getByRole("button", { name: "Close" }).tap();
    await page.evaluate(() => {
      const viewport = window.visualViewport!;
      Reflect.deleteProperty(viewport, "height");
      viewport.dispatchEvent(new Event("resize"));
    });
    await expect(page).toHaveURL(path);
    await expect(rows.nth(post)).toBeInViewport({ ratio: 0.99 });
    await page.mouse.move(200, 350);
    await page.mouse.wheel(0, rotated.height);
    await expect(page).toHaveURL("/profiles/jules/posts/p" + (post + 1) + "/");
  });
}
