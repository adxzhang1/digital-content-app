import { expect, test, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });

async function mockFeed(page: Page, baseURL: string | undefined) {
  const origin = new URL(baseURL!).origin;
  const cursors: string[] = [];
  await page.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    if (["identitytoolkit.googleapis.com", "securetoken.googleapis.com"].includes(url.hostname)) return mockIdentity(route);
    const send = (json: unknown) => route.fulfill({ json, headers: cors });
    if (request.method() === "OPTIONS") return send({});
    if (url.pathname === "/me") return send({ status: "ready", user: viewer });
    if (url.pathname === "/me/saved") return send({ saved: [] });
    if (url.pathname === "/me/activity") return send({ events: [] });
    if (url.pathname === "/me/subscriptions") return send({ profiles: [] });
    if (url.pathname === "/me/orbits") return send({ orbits: [], profiles: [] });
    if (url.pathname === "/subscriptions/profile/p_aria") return send({ subscribed: true });
    if (url.pathname === "/discover" || url.pathname === "/feed") {
      const cursor = url.searchParams.get("cursor") ?? "";
      cursors.push(cursor);
      if (url.searchParams.has("following")) {
        if (cursor) return send({ posts: [], nextCursor: "more" });
        const profile = { profileId: "p_aria", username: "aria", displayName: "Aria Kim" };
        const posts = Array.from({ length: 6 }, (_, index) => ({
          postId: "private_post_" + index, profileId: profile.profileId, profile,
          caption: "Frame " + (index + 1), mediaCount: 1, visibility: "FOLLOWERS", status: "READY",
          createdAt: "2026-01-01T00:00:00Z", likeCount: 0, liked: false, saved: false,
          media: [{ type: "IMAGE", url: origin + "/editorial/05.webp?Expires=2100000000", mediaId: "m_" + index, position: 0 }],
        }));
        return send({ posts, nextCursor: "older" });
      }
      return send({ posts: [] });
    }
    return route.abort();
  });
  return cursors;
}

async function jump(page: Page, number: number) {
  await page.getByRole("button", { name: "Open contents" }).tap();
  await page.getByRole("dialog").getByRole("button", { name: new RegExp("^0" + number + "\\b") }).tap();
  await at(page, number);
}

async function at(page: Page, number: number) {
  const contents = page.getByRole("button", { name: "Open contents" });
  await expect(contents.getByLabel("Post position")).toHaveAttribute("value", String(number));
  await expect(page.getByRole("article")).toBeInViewport({ ratio: 0.98 });
}

async function saved(page: Page) {
  await page.getByRole("link", { name: "Saved", exact: true }).tap();
  await expect(page).toHaveURL("/saved/");
}

test("back from Saved restores the last post of a custom Orbit without adding history for jumps", async ({ page, baseURL }) => {
  const cursors = await mockFeed(page, baseURL);
  await page.addInitScript(() => {
    localStorage.setItem("orbit:guest:orbits:v1", JSON.stringify([{
      orbitId: "1", revision: "a", title: "Sunday stroll", theme: "ocean",
      profileIds: ["orbit-miareyes", "orbit-sofiarossi", "orbit-kaiellis"],
    }]));
  });
  await page.goto("/?orbit=1");
  await at(page, 1);
  const entries = await page.evaluate(() => history.length);
  await jump(page, 3);
  await jump(page, 6);
  await expect(page.getByRole("article")).toContainText("First ones in the water");
  expect(await page.evaluate(() => history.length)).toBe(entries);
  await saved(page);
  await page.goBack();
  await expect(page).toHaveURL("/?orbit=1");
  await at(page, 6);
  await expect(page.getByRole("article")).toContainText("First ones in the water");
  expect(cursors).toEqual([]);
  await page.setViewportSize({ width: 320, height: 568 });
  const end = page.getByRole("button", { name: "Next post" });
  await expect(end).toHaveAccessibleDescription("End of feed");
  await expect(end.getByText("End")).toBeInViewport({ ratio: 1 });

  await page.getByRole("link", { name: "Sunday stroll" }).tap();
  await page.getByRole("button", { name: "Edit Sunday stroll" }).tap();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Orbit name").fill("Sunday sunset");
  await dialog.getByRole("button", { name: "Save changes" }).tap();
  await expect(page.getByRole("link", { name: "Open Sunday sunset" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("link", { name: "Sunday sunset" })).toBeVisible();
  await at(page, 1);
});

test("Back and Forward preserve independent Spotlight entries while a deliberate Home opens at the top", async ({ page, baseURL }) => {
  await mockFeed(page, baseURL);
  await page.goto("/");
  await jump(page, 4);
  await saved(page);
  await page.getByRole("link", { name: "Home", exact: true }).tap();
  await at(page, 1);
  await page.getByRole("button", { name: "Next post" }).tap();
  await at(page, 2);
  await page.goBack();
  await expect(page).toHaveURL("/saved/");
  await page.goBack();
  await at(page, 4);
  await page.goForward();
  await expect(page).toHaveURL("/saved/");
  await page.goForward();
  await at(page, 2);
});

test("a direct post link stays pinned for a fresh visit and keeps its own history selection", async ({ page, baseURL }) => {
  await mockFeed(page, baseURL);
  await page.goto("/?post=orbit-7");
  const kai = page.getByRole("article", { name: "Post by Kai Ellis" });
  await expect(kai).toBeVisible();
  await jump(page, 5);
  await page.getByRole("link", { name: "Spotlight" }).tap();
  await expect(page).toHaveURL("/");
  await at(page, 1);
  await page.goBack();
  await expect(page).toHaveURL("/?post=orbit-7");
  await at(page, 5);
  await page.reload();
  await expect(kai).toBeVisible();
  await at(page, 1);
});

test("Following resumes after Activity without replaying pagination or exposing the selection in history", async ({ page, baseURL }) => {
  const cursors = await mockFeed(page, baseURL);
  await login(page, "/");
  await jump(page, 4);
  await page.getByRole("link", { name: "Following", exact: true }).tap();
  await jump(page, 6);
  await expect(page.getByRole("article")).toContainText("Frame 6");
  await expect(page.getByRole("button", { name: "Load more posts" })).toBeEnabled();
  await expect(page.getByText("End", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => JSON.stringify(history.state))).not.toMatch(/private_post_|Frame 6|u-test|p_aria/);
  await page.getByRole("link", { name: "Activity", exact: true }).tap();
  await expect(page).toHaveURL("/activity/");
  await page.goBack();
  await at(page, 6);
  await expect(page.getByRole("article")).toContainText("Frame 6");
  await expect(page.getByRole("button", { name: "Load more posts" })).toBeEnabled();
  await page.goBack();
  await at(page, 4);
  expect(cursors).toEqual(["", "", "older"]);

  // The same Originals are available to both signed-in and guest readers.
  await saved(page);
  await page.getByRole("button", { name: "More", exact: true }).tap();
  await page.getByRole("button", { name: "Sign out" }).tap();
  await expect(page).toHaveURL("/");
  await at(page, 1);
  await page.goBack();
  await expect(page).toHaveURL("/saved/");
  await page.goBack();
  await at(page, 1);
});
