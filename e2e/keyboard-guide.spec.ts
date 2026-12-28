import { expect, test, type Locator, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

test.use({ viewport: { width: 402, height: 715 }, hasTouch: true, isMobile: true });

test.beforeEach(async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const profiles = Array.from({ length: 12 }, (_, i) => ({
    profileId: "p-" + i, username: i ? "artist" + i : "iris", displayName: i ? "Artist " + i : "Iris",
  }));
  const posts = Array.from({ length: 20 }, (_, i) => ({
    profileId: viewer.profileId, postId: "post_" + i, caption: "Sketch " + i, createdAt: "2026-06-01T18:00:00Z",
    visibility: "FOLLOWERS", status: "READY", mediaCount: 1, likeCount: 0, commentCount: 0,
  }));
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    const send = (json: unknown) => route.fulfill({ json, headers: cors });
    if (request.method() === "OPTIONS") return send({});
    if (url.hostname === "identitytoolkit.googleapis.com") return mockIdentity(route);
    if (url.pathname.startsWith("/subscriptions/profile/")) return send({ subscribed: true });
    switch (url.pathname) {
      case "/me": return send({ status: "ready", user: viewer });
      case "/me/activity": return send({ events: [] });
      case "/me/memberships": return send({ enabled: false, creatorStatus: "disabled", memberships: [] });
      case "/me/subscriptions": return send({ profiles });
      case "/profiles/tester": return send({ profile: { ...viewer, counts: { posts: posts.length, likes: "0" } } });
      case "/profiles/tester/posts": return send({ posts });
      case "/discover": return send({ posts: [] });
      case "/creators/search": return send({ profiles: [] });
      default: return route.abort();
    }
  });
});

// Safari's page scroll may also show up in offsetTop. Replay that pan
// without adjusting the layout viewport, as a real software keyboard does.
function keyboard(page: Page, height?: number, offsetTop = 0) {
  return page.evaluate(({ height, offsetTop }) => {
    const viewport = window.visualViewport!;
    for (const [key, value] of Object.entries({ height, offsetTop })) {
      if (height !== undefined) Object.defineProperty(viewport, key, { value, configurable: true });
      else Reflect.deleteProperty(viewport, key);
    }
    viewport.dispatchEvent(new Event("resize"));
    viewport.dispatchEvent(new Event("scroll"));
  }, { height, offsetTop });
}

async function expectVisibleSearch(field: Locator) {
  await expect(field).toBeFocused();
  await expect.poll(() => field.evaluate(element => {
    const box = element.getBoundingClientRect();
    const header = document.querySelector("body > header")!;
    return getComputedStyle(header).visibility === "visible" && box.top >= header.getBoundingClientRect().bottom &&
      box.bottom <= window.visualViewport!.height - 48 &&
      document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === element;
  })).toBe(true);
}

test("Following stays above a portrait keyboard after a search leaves a single result", async ({ page }) => {
  // Followed Originals precede the synced list, pushing its search lower.
  await page.addInitScript(id => {
    localStorage.setItem("orbit:editorial:v1:" + id, JSON.stringify({
      "orbit-miareyes": { saved: true }, "orbit-renaoki": { saved: true },
    }));
  }, viewer.userId);
  await login(page, "/me/subscriptions/");
  const region = page.getByRole("region", { name: "Following", exact: true });
  const search = region.getByRole("searchbox");
  await search.fill("iris");
  await search.blur();
  const originalHeight = await page.evaluate(() => document.documentElement.scrollHeight);
  await search.fill("");
  await search.evaluate(element => window.scrollBy(0, element.getBoundingClientRect().top - 152));
  await keyboard(page, 350, 125);
  await expectVisibleSearch(search);
  // No viewport event accompanies the shorter list. Scrolling may clamp.
  await search.pressSequentially("iris");
  await expect(region.getByRole("link")).toHaveCount(1);
  await expect(region.getByRole("link")).toContainText("@iris");
  await expectVisibleSearch(search);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(originalHeight);
  // Some mobile keyboards close without taking focus away from the field.
  await keyboard(page);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight)).toBe(originalHeight);
  await expect(search).toBeFocused();
  await keyboard(page, 350);
  await expectVisibleSearch(search);
  await search.blur();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight)).toBe(originalHeight);
  await keyboard(page);
  await expect(search).toHaveValue("iris");
});

test("a busy Studio keeps search clear of both portrait keyboard and masthead", async ({ page }) => {
  await login(page);
  const search = page.getByRole("searchbox", { name: "Search captions and previews" });
  await search.tap();
  const originalHeight = await page.evaluate(() => document.documentElement.scrollHeight);
  await keyboard(page, 345, 90);
  await expectVisibleSearch(search);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(originalHeight);
  await search.evaluate(element => window.scrollBy(0, element.getBoundingClientRect().top - 15));
  await keyboard(page, 330, 155);
  await expectVisibleSearch(search);
  await search.pressSequentially("Sketch");
  await keyboard(page);
  await expect(search).toHaveValue("Sketch");
  await expect(search).toBeFocused();
  await expect(page.getByText(/Rotate to portrait/)).not.toBeVisible();
});

test("portrait search leaves Explore at its native position when already visible", async ({ page }) => {
  await page.clock.install();
  await page.goto("/explore/");
  const search = page.getByRole("textbox", { name: "Search creators and posts" });
  await search.tap();
  const position = () => search.evaluate(element => element.getBoundingClientRect().top);
  const before = await position();
  await keyboard(page, 375, 185);
  await page.clock.fastForward(650);
  await expectVisibleSearch(search);
  expect(await position()).toBe(before);
});
