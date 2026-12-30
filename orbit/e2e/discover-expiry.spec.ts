import { expect, test, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

const caption = "Nightwatch field recordings";
const preview = "Listen along in the studio";
const profile = { username: "mira", displayName: "Mira", profileId: "creator" };
const privateImage = (page: Page) => page.locator('img[src*="private-photo"]');

async function openFeed(page: Page, baseURL: string, destination = "/") {
  await page.clock.install();
  const origin = new URL(baseURL).origin;
  const expires = Math.floor(Date.now() / 1000) + 95;
  const media = (time: number) => [{
    mediaId: "first", position: 0, type: "IMAGE",
    url: origin + "/editorial/01.webp?private-photo=1&Expires=" + time,
  }];
  const post = {
    postId: "invitation", profileId: profile.profileId, visibility: "MEMBERS", locked: false,
    caption, publicPreview: preview, createdAt: "2026-07-03T16:42:00Z", status: "READY",
    media: media(expires), mediaCount: 1, likeCount: 4, commentCount: 1, liked: false,
  };
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const state = { release, reads: [] as string[] };
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    if (["identitytoolkit.googleapis.com", "securetoken.googleapis.com"].includes(url.hostname)) {
      return mockIdentity(route);
    }
    const send = (json: unknown) => route.fulfill({ headers: cors, json });
    if (request.method() === "OPTIONS") return send({});
    if (url.pathname.startsWith("/profiles/mira/posts/")) {
      state.reads.push(url.pathname);
      await hold;
      return send({ post: { ...post, media: media(expires + 3600) } });
    }
    switch (url.pathname) {
      case "/me": return send({ status: "ready", user: viewer });
      case "/subscriptions/profile/creator": return send({ subscribed: true });
      case "/discover": return send({ posts: [] });
      case "/feed": return send({ posts: [
        { ...post, profile },
        { ...post, profile, postId: "second", caption: "Photobook sketches", media: media(expires + 60) },
      ] });
      case "/posts/invitation/comments": return send({ commentCount: 1, comments: [{
        commentId: "one", createdAt: post.createdAt, body: "A private discussion",
        username: viewer.username, displayName: viewer.displayName, canDelete: true,
      }] });
      default: return route.abort();
    }
  });
  await login(page, destination);
  await expect(page.getByText(caption, { exact: true })).toBeVisible();
  return state;
}

test("Spotlight removes expired private media, discussion and draft during a stalled renewal", async ({ page, baseURL }) => {
  const state = await openFeed(page, baseURL!);
  const post = page.getByRole("article", { name: "Post by Mira" }).first();
  const comments = post.getByRole("button", { name: "Comments", exact: true });
  const dialog = page.getByRole("dialog");
  try {
    await comments.click();
    await expect(dialog.getByText("A private discussion")).toBeVisible();
    await dialog.getByRole("textbox").fill("Never carry this into a new session");
    // Model a tab waking just before expiry. The renewal can still succeed
    // after the old grant expires, within the 12-second request timeout.
    await page.clock.fastForward(88_000);
    await expect.poll(() => state.reads.length).toBe(1);
    await expect(dialog).toBeVisible();
    await page.clock.fastForward(9_000);
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText(caption)).toHaveCount(0);
    await expect(post.locator('img[src*="private-photo"]')).toHaveCount(0);
    await expect(post.getByText(preview)).toBeVisible();
    await expect(comments).toHaveCount(0);
  } finally {
    state.release();
  }
  await expect(post.getByText(caption)).toBeVisible();
  await expect(post.locator('img[src*="private-photo"]')).toBeVisible();
  await comments.click();
  await expect(dialog.getByRole("textbox")).toHaveValue("");
  expect(state.reads).toEqual(["/profiles/mira/posts/invitation"]);
});

test("open contents follows the active renewal without reading adjacent posts", async ({ page, baseURL }) => {
  const state = await openFeed(page, baseURL!);
  const contents = page.getByRole("dialog");
  try {
    await page.getByRole("button", { name: "Open contents" }).click();
    await expect(contents).toContainText(caption);
    await page.clock.fastForward(88_000);
    await expect.poll(() => state.reads.length).toBe(1);
    await page.clock.fastForward(9_000);
    await expect(contents).not.toContainText(caption);
    await expect(contents).toContainText(preview);
    await expect(contents).toContainText("Photobook sketches");
  } finally {
    state.release();
  }
  await expect(contents).toContainText(caption);
  await page.clock.fastForward(65_000);
  await expect(contents).not.toContainText("Photobook sketches");
  await expect(contents).toContainText(caption);
  expect(state.reads).toEqual(["/profiles/mira/posts/invitation"]);
});

test("Explore stops matching expired private work and only shows creator previews", async ({ page, baseURL }) => {
  const state = await openFeed(page, baseURL!, "/explore/");
  state.release();
  const search = page.getByLabel("Search creators and posts");
  await search.fill("Nightwatch");
  await expect(privateImage(page)).toHaveCount(1);
  await page.clock.fastForward(100_000);
  await expect(privateImage(page)).toHaveCount(0);
  await expect(page.getByText(caption)).toHaveCount(0);
  await expect(page.getByText(preview, { exact: false })).toHaveCount(0);
  await search.fill("Mira");
  await expect(page.getByText(preview, { exact: false })).toHaveCount(1);
  await expect(page.getByText("Photobook sketches")).toBeVisible();
  await page.clock.fastForward(65_000);
  await expect(privateImage(page)).toHaveCount(0);
  await expect(page.getByText(preview, { exact: false })).toHaveCount(2);
  expect(state.reads).toEqual([]);
});
