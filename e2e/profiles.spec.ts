import { expect, test, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

const profile = {
  profileId: "creator",
  username: "mira",
  displayName: "Mira Cruz",
  bio: "Behind the scenes.",
  counts: { posts: 12, likes: "984" },
  image: { url: "/editorial/avatar-1.webp" },
};

const posts = Array.from({ length: 12 }, (_, index) => {
  const visibility = ["PUBLIC", "MEMBERS", "PUBLIC", "FOLLOWERS"][index % 4];
  const locked = visibility !== "PUBLIC";
  const thumbnail = locked ? null : {
    mediaId: String(index),
    position: 0,
    type: "IMAGE",
    url: `/editorial/${String(index + 1).padStart(2, "0")}.webp`,
  };
  return {
    profileId: profile.profileId,
    postId: `p${index}`,
    visibility,
    locked,
    status: "READY",
    createdAt: "2026-06-21T14:26:38Z",
    caption: locked ? "" : `Field notes ${index}`,
    publicPreview: locked ? `Public preview ${index} from the print room` : undefined,
    likeCount: 124,
    mediaCount: 1,
    thumbnail,
  };
});

async function mockProfile(page: Page) {
  const details: string[] = [];
  await page.route("**/profiles/**", async route => {
    if (route.request().resourceType() !== "fetch") return route.fallback();
    const url = new URL(route.request().url());
    const headers = { "Access-Control-Allow-Origin": "*" };
    if (url.pathname.endsWith("/profiles/mira")) {
      return route.fulfill({ json: { profile }, headers });
    }
    if (url.pathname.endsWith("/public/profiles/mira/posts")) {
      const json = url.searchParams.get("cursor") === "more"
        ? { posts: posts.slice(8) }
        : { posts: posts.slice(0, 8), nextCursor: "more" };
      return route.fulfill({ json, headers });
    }

    const id = url.pathname.match(/\/public\/profiles\/mira\/posts\/(\w+)$/)?.[1];
    const post = posts.find(item => item.postId === id);
    if (!post) return route.fulfill({ status: 404, json: {}, headers });
    details.push(post.postId);
    if (post.locked) {
      return route.fulfill({
        status: 403,
        json: {
          code: "POST_LOCKED", visibility: post.visibility, profileId: post.profileId,
          publicPreview: post.publicPreview,
        },
        headers,
      });
    }
    return route.fulfill({
      json: { post: { ...post, liked: false, media: [post.thumbnail] } },
      headers,
    });
  });
  return details;
}

test("public profiles filter and paginate without loading protected media", async ({ page }) => {
  const details = await mockProfile(page);
  await page.goto("/profiles/mira/");
  await expect(page.getByRole("heading", { name: profile.displayName })).toBeVisible();
  const header = page.getByRole("region", { name: "Profile", exact: true });
  await expect(header.getByRole("button", { name: "Follow", exact: true })).toBeVisible();
  await expect(header.getByRole("link", { name: "Sign in to join" }))
    .toHaveAttribute("href", "/auth/?next=%2Fprofiles%2Fmira%2F");
  const grid = page.getByRole("region", { name: "Posts" });
  await expect(grid.getByRole("link")).toHaveCount(8);
  await grid.getByRole("button", { name: "Members only" }).click();
  await expect(grid.getByRole("link")).toHaveCount(2);
  await expect(grid.getByRole("link", { name: /Members only · Public preview 1 from the print room/ })).toBeVisible();
  await expect(grid.locator("img")).toHaveCount(0);
  await grid.getByRole("button", { name: "Load more posts" }).click();
  await expect(grid.getByRole("link")).toHaveCount(3);
  await grid.getByRole("button", { name: "Posts", exact: true }).click();
  await expect(grid.getByRole("link")).toHaveCount(posts.length);
  expect(details).toEqual([]);
});

test("public viewer gates social actions and skips locked neighbor prefetches", async ({ page }) => {
  const details = await mockProfile(page);
  await page.goto("/profiles/mira/posts/p0/");
  await page.getByRole("button", { name: "Like post" }).click();
  const signIn = page.getByRole("dialog");
  await expect(signIn.getByRole("link", { name: "Sign in" }))
    .toHaveAttribute("href", /next=%2Fprofiles%2Fmira%2Fposts%2Fp0%2F/);
  await signIn.getByRole("button", { name: "Close" }).click();
  await page.mouse.wheel(0, page.viewportSize()?.height ?? 800);
  await expect(page.getByRole("link", { name: "Sign in to join" })).toBeVisible();
  await expect(page).toHaveURL(/\/profiles\/mira\/posts\/p1\/$/);
  expect(details).not.toContain("p1");
  await page.getByRole("button", { name: "Close post" }).click();
  await expect(page.getByRole("heading", { name: profile.displayName })).toBeVisible();
});

test("permalinks outside the first page resolve directly and honor access", async ({ page }) => {
  const details = await mockProfile(page);
  await page.goto("/profiles/mira/posts/p10/");
  await expect(page.getByText("Field notes 10")).toBeVisible();
  await page.goto("/profiles/mira/posts/p11/");
  await expect(page.getByRole("link", { name: "Sign in to follow" })).toBeVisible();
  await expect(page.getByText(posts[11].publicPreview!)).toBeVisible();
  const noPlayback = await page.evaluate(() => Array.from(document.querySelectorAll("video")).every(player =>
    !player.currentSrc && !player.src && !player.srcObject && player.readyState < 2 && !player.videoWidth));
  expect(noPlayback).toBe(true);
  expect(details).toContain("p10");
  expect(details).toContain("p11");
  await page.goto("/profiles/missing/");
  await expect(page.getByRole("heading", { name: "Profile unavailable" })).toBeVisible();
});

test("a static shell keeps the requested creator in links and avoids hydration errors", async ({
  page, baseURL,
}) => {
  const errors: string[] = [];
  page.on("console", message => {
    if (message.type() === "error" && /hydrat/i.test(message.text())) errors.push(message.text());
  });
  await mockProfile(page);
  // Serve the shared placeholder without changing the address bar, as the
  // CloudFront viewer-request function does for the exported HTML.
  await page.route(new URL("/profiles/mira/", baseURL).href, route =>
    route.continue({ url: new URL("/profiles/view/", baseURL).href }));
  await page.goto("/profiles/mira/");
  await expect(page.getByRole("heading", { name: profile.displayName })).toBeVisible();
  await expect(page.locator('nav[aria-label="Main"] a[aria-label="Sign in"]'))
    .toHaveAttribute("href", "/auth/?next=%2Fprofiles%2Fmira%2F");
  expect(errors).toEqual([]);
});

test("following from the viewer unlocks media only after an authorized response", async ({
  page, baseURL,
}) => {
  const origin = new URL(baseURL!).origin;
  const post = posts[3];
  const unlocked = {
    ...post,
    caption: "A private update",
    locked: false,
    thumbnail: { ...posts[0].thumbnail, mediaId: "private" },
  };
  let following = false;
  let readsBeforeFollow = 0;
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    if (["identitytoolkit.googleapis.com", "securetoken.googleapis.com"].includes(url.hostname)) {
      return mockIdentity(route);
    }
    const send = (json: unknown, status = 200) => route.fulfill({ status, json, headers: cors });
    if (request.method() === "OPTIONS") return send({});
    switch (url.pathname) {
      case "/me":
        return send({ status: "ready", user: viewer });
      case "/profiles/mira":
        return send({ profile });
      case "/billing/creators/creator":
        return send({ enabled: false });
      case "/profiles/mira/posts":
        return send({ posts: [following ? unlocked : post] });
      case "/profiles/mira/posts/p3":
        if (!following) {
          readsBeforeFollow++;
          return send({ code: "POST_LOCKED", profileId: post.profileId, visibility: post.visibility }, 403);
        }
        return send({ post: { ...unlocked, media: [unlocked.thumbnail], liked: false } });
      case "/subscriptions/profile/creator":
        if (request.method() === "PUT" && request.headers().authorization) following = true;
        return send({ subscribed: following });
      case "/posts/p3/saved":
        return send({ saved: false });
      default:
        return route.abort();
    }
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "/profiles/mira/posts/p3/");
  await expect(page.getByRole("heading", { name: "Followers only" })).toBeVisible();
  await expect(page.getByText(unlocked.caption)).toHaveCount(0);
  await page.getByRole("button", { name: "Follow", exact: true }).click();
  await expect(page.getByText(unlocked.caption)).toBeVisible();
  await expect(page.getByRole("button", { name: "Like post" })).toBeVisible();
  expect(readsBeforeFollow).toBe(0);
  expect(following).toBe(true);
  await page.getByRole("button", { name: "Close post" }).click();
  await expect(page.getByRole("link", { name: "Add to orbit" }))
    .toHaveAttribute("href", "/orbits/?add=mira");
});
