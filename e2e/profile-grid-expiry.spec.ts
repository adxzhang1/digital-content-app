import { expect, test, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

async function gallery(page: Page, baseURL: string, initiallyExpired = false) {
  const now = Date.now();
  await page.clock.install({ time: new Date(now) });
  const origin = new URL(baseURL).origin;
  const expiry = Math.floor(now / 1000) + (initiallyExpired ? -20 : 90);
  const state = {
    now, lists: 0, batches: [] as string[][], images: [] as string[],
    response: (initiallyExpired ? "stale" : "allow") as "allow" | "stale" | "reject" | "fail",
    hold: Promise.resolve(),
  };
  const thumbnail = (id: string, expiry: number, pass: string) => ({
    mediaId: id, position: 0, type: "IMAGE", width: 200, height: 200,
    url: origin + "/editorial/01.webp?restricted=" + id + "&pass=" + pass + "&Expires=" + expiry,
  });
  const posts = Array.from({ length: 36 }, (_, i) => {
    const postId = "item-" + i;
    return {
      postId, profileId: "creator", status: "READY", createdAt: "2026-01-02T00:00:00Z",
      mediaCount: 1, likeCount: 791, visibility: i === 1 ? "FOLLOWERS" : i === 2 ? "SIGNED_IN" : "MEMBERS",
      caption: "Private caption " + i, publicPreview: "Public introduction " + i,
      locked: false, thumbnail: thumbnail(postId, expiry, "first"),
    };
  });
  await page.route("**/*", async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === origin) {
      if (url.searchParams.has("restricted")) state.images.push(url.searchParams.get("pass")!);
      return route.continue();
    }
    const send = (json: unknown, status = 200) => route.fulfill({ headers: cors, json, status });
    if (req.method() === "OPTIONS") return send({});
    if (["securetoken.googleapis.com", "identitytoolkit.googleapis.com"].includes(url.hostname)) {
      return mockIdentity(route);
    }
    if (url.pathname === "/me") return send({ status: "ready", user: viewer });
    if (url.pathname === "/profiles/mira") return send({ profile: {
      username: "mira", displayName: "Mira", profileId: "creator", bio: "", counts: { posts: 40, likes: "8" },
    } });
    if (url.pathname === "/billing/creators/creator") return send({ enabled: false });
    if (url.pathname === "/subscriptions/profile/creator") return send({ subscribed: true });
    if (url.pathname !== "/profiles/mira/posts") return route.fallback();
    const ids = url.searchParams.get("thumbnailIds")?.split(",");
    if (!ids) {
      state.lists++;
      return send({ posts: [
        ...posts.slice(0, 3),
        { ...posts[3], locked: true, thumbnail: null },
        { ...posts[4], visibility: "PUBLIC", caption: "Public exhibit", thumbnail: null, likeCount: 12 },
        ...posts.slice(5),
      ], nextCursor: "archive" });
    }
    state.batches.push(ids);
    await state.hold;
    if (state.response === "fail") return send({}, 503);
    if (state.response === "reject") return send({}, 403);
    const stale = state.response === "stale";
    return send({ thumbnails: ids.filter(id => stale || id === "item-0").map(id => ({
      postId: id, thumbnail: thumbnail(id, stale ? 1 : expiry + 120, stale ? "stale" : "renewed"),
    })) });
  });
  await login(page, "/profiles/mira/");
  const postsRegion = page.getByRole("region", { name: "Posts", exact: true });
  const first = postsRegion.locator('a[href$="/item-0/"]');
  await expect(first).toBeVisible();
  if (!initiallyExpired) await expect(first.locator("img")).toHaveAttribute("src", /pass=first/);
  return { state, postsRegion, first };
}

test("expiry hides private grid content while one in-view batch checks access", async ({ page, baseURL }) => {
  const { state, postsRegion, first } = await gallery(page, baseURL!);
  await expect(first).toHaveAccessibleName("Private caption 0");
  let release!: () => void;
  state.hold = new Promise<void>(resolve => { release = resolve; });
  try {
    await page.clock.fastForward(95_000);
    await expect(postsRegion.getByText(/Private caption/)).toHaveCount(0);
    await expect(postsRegion.getByRole("link", { name: /Private caption/ })).toHaveCount(0);
    await expect(postsRegion.getByText("791", { exact: true })).toHaveCount(0);
    await expect(postsRegion.locator('img[src*="restricted="]')).toHaveCount(0);
    await expect(first).toHaveAccessibleName(/Members only · Public introduction 0/);
    await expect(postsRegion.getByText("Public exhibit")).toHaveCount(1);
    await expect.poll(() => state.batches.length).toBe(1);
    expect(state.batches[0]).toEqual(expect.arrayContaining(["item-0", "item-1"]));
    expect(state.batches.flat()).not.toContain("item-3");
    expect(state.batches.flat()).not.toContain("item-35");
  } finally {
    release();
  }
  await expect(first.locator("img")).toHaveAttribute("src", /pass=renewed/);
  await expect(first).toHaveAccessibleName("Private caption 0");
  await expect(postsRegion.getByRole("link", { name: /Followers only · Public introduction 1/ })).toBeVisible();
  await expect(postsRegion.getByText("Public introduction 2", { exact: true })).toHaveCount(0);
  state.response = "fail";
  await page.clock.fastForward(125_000);
  await expect(first).toHaveAccessibleName(/Public introduction 0/);
  await expect(first.locator("img")).toHaveCount(0);
  await expect.poll(() => state.batches.length).toBe(2);
  expect(state.batches[1]).toEqual(["item-0"]);
  expect(state.lists).toBe(1);
});

test("a wake after expiry clears protected cards before a rejected renewal", async ({ page, baseURL }) => {
  const { state, postsRegion } = await gallery(page, baseURL!);
  state.response = "reject";
  await page.clock.setSystemTime(new Date(state.now + 100_000));
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await expect(postsRegion.locator('img[src*="restricted="]')).toHaveCount(0);
  await expect(postsRegion.getByText(/Private caption/)).toHaveCount(0);
  await expect(postsRegion.getByRole("alert")).toContainText("Couldn’t load posts");
  expect(state.lists).toBe(1);
  expect(state.batches).toHaveLength(1);
});

test("a background tab redacts private rows and waits for visibility to renew", async ({ page, baseURL }) => {
  const { state, postsRegion, first } = await gallery(page, baseURL!);
  const hidden = (value: boolean) => page.evaluate(isHidden => {
    Object.defineProperty(document, "hidden", { configurable: true, value: isHidden });
    document.dispatchEvent(new Event("visibilitychange"));
  }, value);
  await hidden(true);
  await page.clock.fastForward(95_000);
  await expect(postsRegion.getByText(/Private caption/)).toHaveCount(0);
  await expect(postsRegion.locator("img")).toHaveCount(0);
  await page.clock.fastForward(10_000);
  expect(state.batches).toEqual([]);
  await hidden(false);
  await expect(first.locator("img")).toHaveAttribute("src", /pass=renewed/);
  expect(state.batches).toHaveLength(1);
});

test("a broken thumbnail only retries once and never shadows a later deadline", async ({ page, baseURL }) => {
  const { state, first } = await gallery(page, baseURL!);
  await first.locator("img").dispatchEvent("error");
  await expect(first.locator("img")).toHaveAttribute("src", /pass=renewed/);
  await first.locator("img").dispatchEvent("error");
  await expect(first).toContainText("Open post");
  await page.clock.fastForward(100_000);
  await expect.poll(() => state.batches.length).toBe(2);
  expect(state.batches.flat().filter(id => id === "item-0")).toHaveLength(1);
  await expect(first).toHaveAccessibleName("Private caption 0");
  state.response = "fail";
  await page.clock.fastForward(120_000);
  await expect(first).toHaveAccessibleName(/Members only · Public introduction 0/);
  await expect(first.locator("img")).toHaveCount(0);
});

test("expired links never load even on arrival or stale renewal and offscreen reads stay lazy", async ({ page, baseURL }) => {
  const { state, postsRegion } = await gallery(page, baseURL!, true);
  await expect.poll(() => state.batches.length).toBe(1);
  await expect(postsRegion.getByText(/Private caption/)).toHaveCount(0);
  expect(state.batches.flat()).not.toContain("item-35");
  await postsRegion.locator('a[href$="/item-35/"]').scrollIntoViewIfNeeded();
  await expect.poll(() => state.batches.flat()).toContain("item-35");
  await page.clock.fastForward(120_000);
  await expect(postsRegion.locator('img[src*="restricted="]')).toHaveCount(0);
  expect(state.images).toEqual([]);
  expect(state.batches.flat().length).toBeLessThan(16);
  expect(state.lists).toBe(1);
});
