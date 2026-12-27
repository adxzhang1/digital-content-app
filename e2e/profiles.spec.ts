import { expect, test, type Page } from "@playwright/test";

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
    likeCount: 124,
    mediaCount: 1,
    thumbnail,
  };
});

async function mockProfile(page: Page) {
  const details: string[] = [];
  await page.route("**/profiles/**", async route => {
    if (route.request().resourceType() !== "fetch") return route.continue();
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
        json: { code: "POST_LOCKED", visibility: post.visibility, profileId: post.profileId },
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
  const grid = page.getByRole("region", { name: "Posts" });
  await expect(grid.getByRole("link")).toHaveCount(8);
  await grid.getByRole("button", { name: "Members only" }).click();
  await expect(grid.getByRole("link")).toHaveCount(2);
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
  expect(details).toContain("p10");
  expect(details).toContain("p11");
  await page.goto("/profiles/missing/");
  await expect(page.getByRole("heading", { name: "Profile unavailable" })).toBeVisible();
});
