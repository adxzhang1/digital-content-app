import { expect, test, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

const profile = { username: "river", profileId: "creator", displayName: "River", counts: { posts: 1, likes: "3" } };
const path = "/profiles/river/posts/sunset";
const privateCaption = "A private journal entry";
const privateMedia = (page: Page) => page.locator('img[src*="private-photo"]');
const comments = (page: Page) => page.getByRole("button", { name: "Comments", exact: true });

async function fixture(page: Page, baseURL: string, destination: string) {
  const origin = new URL(baseURL).origin;
  const photo = {
    mediaId: "first", type: "IMAGE", position: 0,
    url: origin + "/editorial/01.webp?private-photo=1&Expires=" + (Math.floor(Date.now() / 1000) + 3600),
  };
  const post = {
    postId: "sunset", profileId: profile.profileId, caption: privateCaption, status: "READY",
    visibility: "FOLLOWERS", locked: false, createdAt: "2026-07-03T16:42:00Z", commentCount: 1,
    media: [photo], mediaCount: 1, liked: false, likeCount: 3,
  };
  const state = {
    reads: 0, lists: 0, rechecks: 0, discussion: 200, detail: 200,
    hold: Promise.resolve(), deleted: false,
  };
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    if (["identitytoolkit.googleapis.com", "securetoken.googleapis.com"].includes(url.hostname)) return mockIdentity(route);
    const send = (json: unknown, status = 200) => route.fulfill({ headers: cors, json, status });
    if (request.method() === "OPTIONS") return send({});
    switch (url.pathname) {
      case "/me": return send({ status: "ready", user: viewer });
      case "/discover": return send({ posts: [] });
      case "/profiles/river": return send({ profile });
      case "/posts/sunset/saved": return send({ saved: true });
      case "/subscriptions/profile/creator": return send({ subscribed: state.detail === 200 });
      case "/billing/creators/creator": return send({ enabled: false });
      case "/profiles/river/posts":
      case "/feed":
        state.lists++;
        return send({ posts: [{ ...post, profile, thumbnail: photo, saved: true }] });
      case path:
        if (state.reads) {
          state.rechecks++;
          await state.hold;
        }
        if (state.detail === 403) {
          return send({ code: "POST_LOCKED", profileId: profile.profileId, visibility: "FOLLOWERS" }, 403);
        }
        if (state.detail !== 200) return send({}, state.detail);
        return send({ post });
      case "/posts/sunset/comments":
        state.reads++;
        if (state.discussion !== 200) return send({ message: "Unavailable." }, state.discussion);
        return send({ commentCount: state.deleted ? 0 : 1, comments: state.deleted ? [] : [{
          commentId: "reply", body: "My reply", createdAt: post.createdAt, canDelete: true,
          username: viewer.username, displayName: viewer.displayName,
        }] });
      case "/posts/sunset/comments/reply":
        state.deleted = true;
        return send({ message: "Post or comment unavailable." }, 404);
      default: return route.abort();
    }
  });
  await login(page, destination);
  await expect(privateMedia(page).first()).toBeVisible();
  await expect(page.getByText(privateCaption)).toBeVisible();
  return state;
}

async function expectRedacted(page: Page) {
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText(privateCaption)).toHaveCount(0);
  await expect(privateMedia(page)).toHaveCount(0);
  await expect(comments(page)).toHaveCount(0);
}

for (const destination of ["/", path + "/"]) {
  const feed = destination === "/";
  const surface = feed ? "Spotlight" : "profile";
  test(surface + " clears a rejected discussion and post while one access check is pending", async ({ page, baseURL }) => {
    const state = await fixture(page, baseURL!, destination);
    let release!: () => void;
    state.hold = new Promise<void>(resolve => { release = resolve; });
    state.discussion = 404;
    state.detail = 403;
    try {
      await comments(page).tap();
      await expect.poll(() => state.rechecks).toBe(1);
      await expectRedacted(page);
    } finally {
      release();
    }
    await expect(page.getByRole("heading", { name: "Followers only" })).toBeVisible();
    await expectRedacted(page);
    expect(state).toMatchObject({ reads: 1, lists: 1, rechecks: 1 });
  });

  test(surface + " keeps private media hidden after a failed check until the viewer retries", async ({ page, baseURL }) => {
    const state = await fixture(page, baseURL!, destination);
    state.discussion = 404;
    state.detail = 503;
    await comments(page).tap();
    const retry = page.getByRole("button", { name: feed ? "Retry loading media" : "Try again" });
    await expect(retry).toBeVisible();
    await expectRedacted(page);
    expect(state).toMatchObject({ reads: 1, lists: 1, rechecks: 1 });
    state.detail = 200;
    await retry.tap();
    await expect(privateMedia(page).first()).toBeVisible();
    await expect(page.getByText(privateCaption)).toBeVisible();
    await expect(comments(page)).toBeEnabled();
    await expect(page.getByRole("button", { name: "Remove from saved" })).toBeEnabled();
    expect(state).toMatchObject({ reads: 1, lists: 1, rechecks: 2 });
  });

  test(surface + " handles discussion session rejection without replaying stale requests", async ({ page, baseURL }) => {
    const state = await fixture(page, baseURL!, destination);
    state.discussion = feed ? 401 : 403;
    await comments(page).tap();
    await expect(page.getByRole("button", { name: feed ? "Retry live feed" : "Try again" })).toBeVisible();
    await expectRedacted(page);
    expect(state).toMatchObject({ reads: 1, lists: 1, rechecks: 0 });
  });

  test(surface + " removes a withdrawn post after a single detail check", async ({ page, baseURL }) => {
    const state = await fixture(page, baseURL!, destination);
    state.discussion = 404;
    state.detail = 404;
    await comments(page).tap();
    if (feed) await expect(page.getByRole("article", { name: "Post by Mia Reyes" })).toBeVisible();
    else await expect(page.getByText("This post is unavailable.")).toBeVisible();
    await expectRedacted(page);
    expect(state).toMatchObject({ reads: 1, lists: 1, rechecks: 1 });
    if (!feed) {
      state.detail = 200;
      await page.getByRole("button", { name: "Try again" }).tap();
      await expect(page.getByText(privateCaption)).toBeVisible();
      expect(state.rechecks).toBe(2);
    }
  });
}

test("a stalled detail recheck times out without exposing the post or starting a loop", async ({ page, baseURL }) => {
  await page.clock.install();
  const state = await fixture(page, baseURL!, path + "/");
  let release!: () => void;
  state.hold = new Promise<void>(resolve => { release = resolve; });
  state.discussion = 404;
  const retry = page.getByRole("button", { name: "Try again" });
  try {
    await comments(page).tap();
    await expect.poll(() => state.rechecks).toBe(1);
    await page.clock.fastForward(13_000);
    await expect(retry).toBeVisible();
    await page.clock.fastForward(60_000);
  } finally {
    release();
  }
  await expectRedacted(page);
  expect(state.rechecks).toBe(1);
  await retry.tap();
  await expect(page.getByText(privateCaption)).toBeVisible();
  expect(state.rechecks).toBe(2);
});

test("a missing comment or temporary read error only refreshes the discussion", async ({ page, baseURL }) => {
  const state = await fixture(page, baseURL!, "/");
  state.discussion = 503;
  await comments(page).tap();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("alert")).toHaveText("Unavailable.");
  state.discussion = 200;
  await dialog.getByRole("button", { name: "Try again" }).tap();
  await dialog.getByRole("textbox").fill("Keep this different comment");
  await dialog.getByRole("button", { name: "Delete comment" }).tap();
  await dialog.getByText("Delete comment", { exact: true }).tap();
  await expect(dialog.getByText("No comments yet")).toBeVisible();
  await expect(dialog.getByRole("textbox")).toHaveValue("Keep this different comment");
  await dialog.getByRole("button", { name: "Close" }).tap();
  await expect(privateMedia(page).first()).toBeVisible();
  await expect(page.getByText(privateCaption)).toBeVisible();
  expect(state).toMatchObject({ reads: 3, lists: 1, rechecks: 0, deleted: true });
});
