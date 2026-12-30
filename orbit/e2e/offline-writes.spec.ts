import { expect, test, type BrowserContext, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

test.use({ serviceWorkers: "block" });

const other = { ...viewer, username: "other", userId: "u-other", profileId: "p-other", email: "other@example.test" };
const creator = { username: "river", displayName: "River", profileId: "p-river" };
const post = {
  postId: "post_one", profileId: creator.profileId, profile: creator,
  status: "READY", visibility: "PUBLIC", caption: "First light", createdAt: "2026-01-01T12:00:00Z",
  media: [{ mediaId: "cover", type: "IMAGE", position: 0, url: "/editorial/01.webp" }],
  mediaCount: 1, likeCount: 0, liked: false, saved: false,
};

// Both tabs use the real Firebase browser SDK and its shared persistence.
// All remote requests (including sign-in and the upload) remain synthetic.
async function services(context: BrowserContext, baseURL: string) {
  const origin = new URL(baseURL).origin;
  const state = { switched: false, offline: false, writes: [] as string[], completions: 0 };
  await context.route("**/*", route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === origin) return route.continue();
    const send = (json: unknown) => route.fulfill({ json, headers: cors });
    if (req.method() === "OPTIONS") return send({});
    if (["identitytoolkit.googleapis.com", "securetoken.googleapis.com"].includes(url.hostname)) {
      if (!state.switched) return mockIdentity(route);
      const info = { localId: "other-viewer", emailVerified: true, email: other.email };
      if (url.pathname.endsWith("accounts:lookup")) return send({ users: [info] });
      if (url.pathname.endsWith("accounts:signInWithPassword")) {
        return send({ ...info, idToken: "other-token", refreshToken: "other-refresh", expiresIn: "3600" });
      }
      return route.abort();
    }
    const token = req.headers().authorization;
    switch (url.pathname) {
      case "/me": return send({ status: "ready", user: token === "Bearer other-token" ? other : viewer });
      case "/discover": return send({ posts: [] });
      case "/feed": return send({ posts: [post] });
      case "/profiles/river": return send({ profile: { ...creator, bio: "", counts: { posts: 0, likes: "0" } } });
      case "/profiles/river/posts":
      case "/public/profiles/river/posts": return send({ posts: [] });
      case "/billing/creators/p-river": return send({ enabled: false });
      case "/profiles/river/posts/post_one": return send({ post });
      case "/subscriptions/profile/p-river": return send({ subscribed: false });
      case "/posts/post_one/comments":
        if (req.method() === "GET") return send({ comments: [], commentCount: 0 });
        state.writes.push(token);
        return state.offline ? route.abort("internetdisconnected") : send({ commentId: "c1" });
      case "/profiles/tester": return send({ profile: { ...viewer, bio: "", counts: { posts: 0, likes: "0" } } });
      case "/profiles/tester/posts": return send({ posts: [] });
      case "/me/memberships": return send({ enabled: false, memberships: [], creatorStatus: "disabled" });
      case "/me/profile-picture": return send({
        profilePicture: { imageId: "picture" },
        upload: { url: "https://storage.example.test/fixture", fields: {} },
      });
      case "/me/profile-picture/complete":
        state.completions++;
        return send({ profilePicture: { imageId: "picture" } });
      default: return route.abort();
    }
  });
  return state;
}

async function signOutFromOtherTab(context: BrowserContext) {
  const otherTab = await context.newPage();
  await otherTab.goto("/");
  await expect(otherTab.getByRole("link", { name: "@tester" })).toBeVisible();
  await otherTab.getByRole("button", { name: "More", exact: true }).click();
  await otherTab.getByRole("button", { name: "Sign out" }).click();
  await expect(otherTab.getByRole("link", { name: "Sign in", exact: true }).first()).toBeVisible();
  return otherTab;
}

async function switchAccount(page: Page) {
  await page.goto("/auth/?next=%2F");
  await page.getByLabel("Email address").fill(other.email);
  await page.getByLabel("Password", { exact: true }).fill("example-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("link", { name: "@other" })).toBeVisible();
}

test("guest orbits update immediately on this device while offline", async ({ page, context, baseURL }) => {
  await services(context, baseURL!);
  await page.goto("/orbits/");
  await page.getByRole("button", { name: "New orbit" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Orbit name").fill("My guest feed");
  await dialog.getByRole("button", { name: /@miareyes/ }).click();
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await dialog.getByRole("button", { name: "Create orbit" }).click();
  await expect(page.getByRole("link", { name: "Open My guest feed" })).toBeVisible();
});

test("a late follow result belongs only to the account that clicked", async ({ page, context, baseURL }) => {
  const state = await services(context, baseURL!);
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const calls: string[] = [];
  await page.route("**/subscriptions/profile/p-river", async route => {
    const request = route.request();
    if (request.method() !== "PUT") return route.fallback();
    calls.push(request.headers().authorization);
    if (calls.length === 1) await delayed;
    await route.fulfill({ headers: cors, json: { subscribed: true } });
  });
  await login(page, "/profiles/river/");
  const header = page.getByRole("region", { name: "Profile", exact: true });
  const follow = header.getByRole("button", { name: "Follow", exact: true });
  await follow.click();
  await expect.poll(() => calls).toEqual(["Bearer mock-id-token"]);
  const tab = await signOutFromOtherTab(context);
  await expect(page.getByRole("link", { name: "Sign in", exact: true }).first()).toBeVisible();
  state.switched = true;
  await switchAccount(tab);
  await page.bringToFront();
  await expect(page.getByRole("link", { name: "@other" })).toBeVisible();
  const response = page.waitForResponse(r => r.request().method() === "PUT" &&
    r.url().endsWith("/subscriptions/profile/p-river"));
  release();
  await (await response).finished();
  await expect(follow).toBeEnabled();
  await follow.click();
  await expect(header.getByRole("button", { name: "Following", exact: true })).toBeEnabled();
  expect(calls).toEqual(["Bearer mock-id-token", "Bearer other-token"]);
});

test("an offline comment cannot replay under another account on reconnect", async ({ page, context, baseURL }) => {
  const state = await services(context, baseURL!);
  await login(page, "/");
  const comments = page.getByRole("article", { name: "Post by River" }).getByRole("button", { name: "Comments" });
  await comments.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("A private draft");
  state.offline = true;
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await dialog.getByRole("button", { name: "Post comment" }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog.getByRole("textbox")).toHaveValue("A private draft");
  await dialog.getByRole("button", { name: "Close" }).click();
  const second = await signOutFromOtherTab(context);
  await expect(page.getByRole("link", { name: "Sign in", exact: true }).first()).toBeVisible();
  state.switched = true;
  await switchAccount(second);
  state.offline = false;
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByRole("link", { name: "@other" })).toBeVisible();
  await comments.click();
  await expect(dialog.getByRole("textbox")).toHaveValue("");
  expect(state.writes).toEqual(["Bearer mock-id-token"]);
});

test("sign-out in another tab aborts an avatar upload before finalization", async ({ page, context, baseURL }) => {
  const state = await services(context, baseURL!);
  const upload = "https://storage.example.test/fixture";
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await page.route(upload, async route => {
    if (route.request().method() === "POST") await delayed;
    await route.fulfill({ headers: cors, status: 204 });
  });
  await login(page);
  await page.getByRole("button", { name: "Edit profile picture" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Profile picture", { exact: true }).setInputFiles("orbit/apps/web/public/editorial/avatar-1.webp");
  const start = page.waitForRequest(req => req.url() === upload && req.method() === "POST");
  let aborted = false;
  page.on("requestfailed", req => {
    if (req.url() === upload) aborted = true;
  });
  await dialog.getByRole("button", { name: "Save" }).click();
  await start;
  try {
    await signOutFromOtherTab(context);
    await expect(page.getByRole("link", { name: "Create account" }).first()).toBeVisible();
    await expect.poll(() => aborted).toBeTruthy();
  } finally {
    release();
  }
  expect(state.completions).toBe(0);
});
