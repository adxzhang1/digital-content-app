import { expect, test, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

test.use({ viewport: { width: 402, height: 715 }, isMobile: true, hasTouch: true });

const profilePath = "/profiles/" + viewer.username;
const path = profilePath + "/posts/first/";
const manage = (page: Page) => page.getByRole("button", { name: "Manage post" });
const actions = (page: Page) => page.getByRole("group", { name: "Owner actions", includeHidden: true });

async function setup(page: Page, baseURL: string, owner = true) {
  const origin = new URL(baseURL).origin;
  const profile = {
    profileId: owner ? viewer.profileId : "someone-else",
    username: viewer.username, displayName: "Tester", counts: { posts: 2, likes: "0" },
  };
  const posts = ["first", "second"].map(postId => ({
    postId, profileId: profile.profileId, caption: "Photo " + postId, visibility: "PUBLIC", status: "READY",
    locked: false, mediaCount: 1, likeCount: 0, createdAt: "2026-12-26T12:00:00Z",
    thumbnail: { mediaId: postId, type: "IMAGE", position: 0, url: "/editorial/03.webp" },
  }));
  const deletions: string[] = [];
  await page.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    if (["identitytoolkit.googleapis.com", "securetoken.googleapis.com"].includes(url.hostname)) return mockIdentity(route);
    const send = (json: unknown, status = 200) => route.fulfill({ headers: cors, json, status });
    if (request.method() === "OPTIONS") return send({});
    if (url.pathname === "/me") return send({ status: "ready", user: viewer });
    if (url.pathname === profilePath) return send({ profile });
    if (url.pathname === profilePath + "/posts") return send({ posts });
    const post = posts.find(item => url.pathname === profilePath + "/posts/" + item.postId);
    if (!post) return route.fallback();
    if (request.method() === "DELETE") {
      deletions.push(url.pathname + url.search);
      return send({ message: "Mock delete failed." }, 500);
    }
    return send({ post: { ...post, media: [post.thumbnail], liked: false, saved: false } });
  });
  await login(page, path);
  await expect(page.getByText("Photo first")).toBeVisible();
  return deletions;
}

test("outside taps and Post options dismiss the owner menu without swallowing the next action", async ({ page, baseURL }) => {
  await setup(page, baseURL!);
  await manage(page).tap();
  await expect(actions(page)).toBeInViewport({ ratio: 1 });
  await page.touchscreen.tap(50, 320);
  await expect(manage(page)).toHaveAttribute("aria-expanded", "false");
  await manage(page).tap();
  await page.getByRole("button", { name: "More options" }).tap();
  const options = page.getByRole("dialog", { name: "Post options" });
  await expect(options).toBeVisible();
  await expect(actions(page)).toHaveCount(0);
  await options.getByRole("button", { name: /Close/ }).tap();
  await expect(manage(page)).toHaveAttribute("aria-expanded", "false");
  // Keyboard/assistive activation can open another sheet without pointerdown.
  await manage(page).tap();
  await page.getByRole("button", { name: "More options" }).dispatchEvent("click");
  await expect(options).toBeVisible();
  await expect(actions(page)).toHaveCount(0);
});

test("Escape returns focus to Manage post and changing posts clears the owner menu", async ({ page, baseURL }) => {
  await setup(page, baseURL!);
  await manage(page).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Remove from profile" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(manage(page)).toBeFocused();
  await expect(actions(page)).toHaveCount(0);
  await expect(page).toHaveURL(path);

  await manage(page).tap();
  await page.mouse.move(40, 300);
  await page.mouse.wheel(0, 715);
  await expect(page).toHaveURL(profilePath + "/posts/second/");
  await expect(manage(page)).toHaveAttribute("aria-expanded", "false");
  await page.mouse.wheel(0, -715);
  await expect(page).toHaveURL(path);
  await expect(manage(page)).toHaveAttribute("aria-expanded", "false");
  await expect(actions(page)).toHaveCount(0);
});

test("owner deletion choices keep their distinct confirmations and cancel safely", async ({ page, baseURL }) => {
  const deletions = await setup(page, baseURL!);
  for (const [width, height, name, question, query] of [
    [320, 568, "Remove from profile", "Remove this post from your profile?", ""],
    [640, 220, "Delete permanently", "Permanently delete this post and its media? This cannot be undone.", "?deleteMode=force"],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const confirm of [false, true]) {
      await manage(page).tap();
      const choice = page.getByRole("button", { name });
      await expect(choice).toBeInViewport({ ratio: 1 });
      const prompt = page.waitForEvent("dialog");
      const click = choice.tap();
      const dialog = await prompt;
      expect(dialog.message()).toBe(question);
      if (confirm) await dialog.accept();
      else await dialog.dismiss();
      await click;
      await expect(actions(page)).toHaveCount(0);
      await expect(manage(page)).toBeFocused();
      if (confirm) {
        await expect(page.getByText("Mock delete failed.")).toBeVisible();
        expect(deletions.shift()).toBe(path.slice(0, -1) + query);
      }
      expect(deletions).toEqual([]);
    }
  }
});

test("a matching handle alone does not grant the owner controls", async ({ page, baseURL }) => {
  await setup(page, baseURL!, false);
  await expect(manage(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "More options" })).toBeVisible();
});
