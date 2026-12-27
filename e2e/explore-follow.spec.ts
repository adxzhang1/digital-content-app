import { expect, test, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });

async function directory(page: Page, baseURL: string, exclusive = false) {
  const origin = new URL(baseURL).origin;
  const state = {
    follows: false, failReload: false,
    reads: [] as string[], changes: [] as string[], pages: [] as number[],
  };
  function post(index: number) {
    // The first creator has a public cover on page one. Their protected
    // work on a later page must still be rechecked on Follow and Unfollow.
    const restricted = exclusive && index === 15;
    const number = restricted ? 0 : index;
    const profileId = "p_" + number;
    const locked = restricted && !state.follows;
    return {
      postId: "post_" + index, profileId, visibility: restricted ? "FOLLOWERS" : "PUBLIC",
      profile: { profileId, username: "test" + number, displayName: "Creator " + number },
      status: "READY", locked, mediaCount: 1, liked: false, saved: false, likeCount: 0, createdAt: "2026-01-01T00:00:00.000Z",
      caption: locked ? "" : restricted ? "Private edition" : "Public edition " + index,
      publicPreview: restricted ? "Next edition" : undefined,
      media: locked ? [] : [{
        type: "IMAGE", position: 0, mediaId: "m_" + index,
        url: restricted ? "/editorial/01.webp?protected" : "/editorial/05.webp",
      }],
    };
  }
  await page.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    if (["identitytoolkit.googleapis.com", "securetoken.googleapis.com"].includes(url.hostname)) {
      return mockIdentity(route);
    }
    const send = (json: unknown, status = 200) => route.fulfill({ json, headers: cors, status });
    if (request.method() === "OPTIONS") return send({});
    if (url.pathname === "/me") return send({ status: "ready", user: viewer });
    if (url.pathname === "/profiles/test0/posts/post_0") return send({ post: post(0) });
    if (url.pathname.startsWith("/subscriptions/profile/")) {
      const id = url.pathname.split("/").at(-1)!;
      if (request.method() === "GET") state.reads.push(id);
      else if (id === "p_0") {
        state.changes.push(request.method());
        state.follows = request.method() === "PUT";
      }
      return send({ subscribed: id === "p_0" && state.follows });
    }
    if (url.pathname === "/feed") {
      const cursor = Number(url.searchParams.get("cursor") ?? 0);
      state.pages.push(cursor);
      if (state.failReload) return send({}, 503);
      if (url.searchParams.has("following")) return send({ posts: state.follows ? [post(0)] : [] });
      return send({
        posts: Array.from({ length: 8 }, (_, i) => post(cursor * 8 + i)),
        nextCursor: cursor < 2 ? String(cursor + 1) : undefined,
      });
    }
    return route.abort();
  });
  await login(page, "/explore/?view=creators");
  return state;
}

const creator = (page: Page, number: number) =>
  page.getByRole("link", { name: "Creator " + number + " @test" + number, exact: true });
const follow = (page: Page, number: number) => creator(page, number).locator("..").getByRole("button");

test("public creator rows load follow status on demand without replaying three pages", async ({ page, baseURL }) => {
  const api = await directory(page, baseURL!);
  const first = follow(page, 0);
  await expect(first).toBeEnabled();
  const more = page.getByRole("button", { name: "Load more" });
  await more.tap();
  await more.tap();
  await expect(creator(page, 23)).toBeVisible();
  expect(api.reads.length).toBeLessThan(12);
  expect(api.reads).not.toContain("p_12");
  await creator(page, 12).focus();
  await expect(follow(page, 12)).toBeEnabled();
  expect(api.reads).toContain("p_12");
  await first.tap();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await first.tap();
  await expect(first).toHaveAttribute("aria-pressed", "false");
  expect(api.changes).toEqual(["PUT", "DELETE"]);
  expect(api.pages).toEqual([0, 1, 2]);
});

test("Unfollow still removes public work from the active Following feed", async ({ page, baseURL }) => {
  const api = await directory(page, baseURL!);
  await follow(page, 0).tap();
  await expect(follow(page, 0)).toHaveAttribute("aria-pressed", "true");
  await page.goto("/?tab=following");
  const post = page.getByRole("article");
  await expect(post).toContainText("Public edition 0");
  await post.getByTitle("Unfollow @test0").tap();
  await expect(page.getByRole("heading", { name: "Your following feed" })).toBeVisible();
  await expect(post).toHaveCount(0);
  expect(api.changes).toEqual(["PUT", "DELETE"]);
  expect(api.pages).toEqual([0, 0, 0]);
});

test("a follower post on a later page refreshes on Follow and stays redacted if Unfollow reload fails", async ({ page, baseURL }) => {
  const api = await directory(page, baseURL!, true);
  const first = follow(page, 0);
  await expect(first).toBeEnabled();
  await page.getByRole("button", { name: "Load more" }).tap();
  await expect(creator(page, 14)).toBeVisible();
  await first.tap();
  await expect.poll(() => api.pages).toEqual([0, 1, 0, 1]);
  const all = page.getByRole("link", { name: "All posts" });
  await all.tap();
  await expect(page.getByText("Private edition")).toBeVisible();
  const media = page.locator('img[src*="?protected"]');
  await expect(media).toHaveCount(1);
  await page.getByRole("link", { name: "Creators", exact: true }).tap();
  api.failReload = true;
  await first.tap();
  await expect(page.getByRole("button", { name: "Retry live feed" })).toBeVisible();
  await all.tap();
  await expect(page.getByText("Followers only · Next edition")).toBeVisible();
  await expect(page.getByText("Private edition")).toHaveCount(0);
  await expect(media).toHaveCount(0);
  expect(api.changes).toEqual(["PUT", "DELETE"]);
  expect(api.pages).toEqual([0, 1, 0, 1, 0]);
});
