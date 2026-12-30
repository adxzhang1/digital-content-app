import { expect, test, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

const profile = "/profiles/tester/";
const postPath = profile + "posts/shot/";
const lockedPath = profile + "posts/locked/";
const source = { ...viewer, bio: "", counts: { posts: 2, likes: "0" } };
const photo = { mediaId: "image", type: "IMAGE", position: 0, url: "/editorial/03.webp", width: 400, height: 600 };
const post = {
  postId: "shot", profileId: source.profileId, profile: source, caption: "Sunlit stairs",
  status: "READY", visibility: "PUBLIC", createdAt: "2026-12-01T00:00:00Z", locked: false,
  mediaCount: 1, media: [photo], thumbnail: photo, likeCount: 0, liked: false, saved: true,
};
const locked = {
  ...post, postId: "locked", visibility: "MEMBERS", locked: true, caption: "", thumbnail: null,
  media: [], membershipPlan: null,
};

async function services(page: Page, baseURL: string) {
  const origin = new URL(baseURL).origin;
  const state = { deleted: false, denySaved: false, savedReads: 0 };
  await page.context().route("**/*", route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === origin) return route.continue();
    const send = (json: unknown, status = 200) => route.fulfill({ headers: cors, json, status });
    if (req.method() === "OPTIONS") return send({});
    if (["securetoken.googleapis.com", "identitytoolkit.googleapis.com"].includes(url.hostname)) {
      return mockIdentity(route);
    }
    if (req.method() !== "GET") return route.fallback();
    switch (url.pathname) {
      case "/me": return send({ status: "ready", user: viewer });
      case "/me/activity": return send({ events: [{
        id: "event", kind: "LIKE", postId: "shot", createdAt: post.createdAt, read: true,
        actor: { profileId: "river", username: "river", displayName: "River" },
      }] });
      case "/me/saved":
        state.savedReads++;
        return state.denySaved ? send({}, 403) : send({ saved: [{
          postId: post.postId, username: source.username, caption: "Private bookmark",
          thumbnail: photo.url + "?private=bookmark",
        }] });
      case "/me/memberships": return send({ enabled: false, creatorStatus: "disabled", memberships: [] });
      case "/creators/search": return send({ profiles: [] });
      case "/discover":
      case "/feed": return send({ posts: [post] });
      case "/profiles/tester": return send({ profile: source });
      case "/profiles/tester/posts":
      case "/public/profiles/tester/posts": return send({ posts: state.deleted ? [] : [post, locked] });
      case "/profiles/tester/posts/shot":
      case "/public/profiles/tester/posts/shot": return state.deleted ? send({}, 404) : send({ post });
      case "/subscriptions/profile/p-test": return send({ subscribed: false });
      case "/billing/creators/p-test": return send({ enabled: false });
      default: return route.fallback();
    }
  });
  return state;
}

const open = (page: Page) => page.locator(`a[href="${postPath}"]`).first().tap();
const close = (page: Page) => page.getByRole("button", { name: "Close post" }).tap();

test("Close restores Saved List and checks access before showing remote cards again", async ({ page, baseURL }) => {
  const api = await services(page, baseURL!);
  await login(page, "/saved/");
  const list = page.getByRole("button", { name: "List view" });
  await list.tap();
  const entry = await page.evaluate(() => history.state);
  expect(entry.orbitSavedList).toBe(true);
  expect(JSON.stringify(entry)).not.toMatch(/Private bookmark|private=bookmark|u-test/);
  await open(page);
  await close(page);
  await expect(page).toHaveURL("/saved/");
  await expect(list).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Private bookmark")).toBeVisible();
  api.denySaved = true;
  await open(page);
  await close(page);
  await expect(page).toHaveURL("/saved/");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("verify access");
  await expect(page.getByText("Private bookmark")).toHaveCount(0);
  await expect(page.locator('img[src*="private=bookmark"]')).toHaveCount(0);
  expect(api.savedReads).toBeGreaterThanOrEqual(3);
});

test("the profile filter survives a permalink visit and a new profile entry starts unfiltered", async ({ page, baseURL }) => {
  await services(page, baseURL!);
  await page.goto(profile);
  const members = page.getByRole("button", { name: "Members only" });
  await members.tap();
  await page.locator(`a[href="${lockedPath}"]`).tap();
  await close(page);
  await expect(page).toHaveURL(profile);
  await expect(members).toHaveAttribute("aria-pressed", "true");
  await page.goto("/about/");
  await page.goto(profile);
  await expect(members).toHaveAttribute("aria-pressed", "false");
});

test("Escape returns to Explore with its search intact", async ({ page, baseURL }) => {
  await services(page, baseURL!);
  await page.goto("/explore/");
  await page.getByLabel("Search creators and posts").fill("Sunlit");
  await expect(page).toHaveURL("/explore/?q=Sunlit");
  await open(page);
  await expect(page.getByRole("button", { name: "Close post" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL("/explore/?q=Sunlit");
  await expect(page.getByLabel("Search creators and posts")).toHaveValue("Sunlit");
});

test("browsers without the Navigation API can return after swiping to another post", async ({ page, baseURL }) => {
  await services(page, baseURL!);
  await page.addInitScript(() => Object.defineProperty(window, "navigation", { value: undefined }));
  await page.goto("/explore/");
  await open(page);
  await expect(page.getByRole("button", { name: "Close post" })).toBeVisible();
  await page.mouse.wheel(0, 844);
  await expect(page).toHaveURL(lockedPath);
  await close(page);
  await expect(page).toHaveURL("/explore/");
});

for (const path of ["/activity/", "/me/"]) {
  test(`Close returns the creator to ${path}`, async ({ page, baseURL }) => {
    await services(page, baseURL!);
    await login(page, path);
    await open(page);
    await close(page);
    await expect(page).toHaveURL(path);
  });
}

test("View profile on an unavailable post always goes to its creator", async ({ page, baseURL }) => {
  const api = await services(page, baseURL!);
  await page.goto("/explore/");
  api.deleted = true;
  await open(page);
  await page.getByRole("button", { name: "View profile", exact: true }).tap();
  await expect(page).toHaveURL(profile);
});

test("new tabs and reloads fall back to the creator", async ({ page, baseURL }) => {
  await services(page, baseURL!);
  await page.goto("/explore/");
  const tab = page.context().waitForEvent("page");
  await page.locator(`a[href="${postPath}"]`).click({ modifiers: ["ControlOrMeta"] });
  const other = await tab;
  await close(other);
  await expect(other).toHaveURL(profile);
  await other.close();
  await open(page);
  await expect(page).toHaveURL(postPath);
  await page.reload();
  await close(page);
  await expect(page).toHaveURL(profile);
});

test("direct opens, untrusted referrers and a mismatched prior entry cannot redirect Close", async ({ page, baseURL }) => {
  await services(page, baseURL!);
  for (const referer of [undefined, "https://unrelated.example.test/explore/", baseURL + "/about/", baseURL + "/explore/"]) {
    await page.goto("/help/");
    await page.goto(postPath, { referer });
    await close(page);
    await expect(page).toHaveURL(profile);
  }
});

test("sign-in returns to a post without making auth a Close destination", async ({ page, baseURL }) => {
  await services(page, baseURL!);
  await page.goto("/explore/");
  await login(page, postPath);
  await close(page);
  await expect(page).toHaveURL(profile);
});

test("a session change in a second tab cancels the previous return path", async ({ page, baseURL }) => {
  await services(page, baseURL!);
  await login(page, "/explore/");
  await open(page);
  await expect(page.getByRole("button", { name: "Close post" })).toBeVisible();
  const guest = page.waitForResponse(response => response.url().endsWith("/public/profiles/tester/posts"));
  const second = await page.context().newPage();
  await second.goto("/");
  await second.getByRole("button", { name: "More", exact: true }).tap();
  await second.getByRole("button", { name: "Sign out" }).tap();
  await page.bringToFront();
  await guest;
  await close(page);
  await expect(page).toHaveURL(profile);
});
