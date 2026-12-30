import { expect, test, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";
import type { SavedPost } from "../apps/web/src/features/social/social-api";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

const first = {
  postId: "first", username: "alex", caption: "Only in the first account",
  thumbnail: "/editorial/01.webp?private=first",
};
const other = { ...viewer, userId: "u-other", profileId: "p-other", username: "other", email: "other@example.test" };

function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function library(page: Page, baseURL: string, firstPage: SavedPost[] = [first]) {
  const state = {
    switched: false, get: 200, remove: 200, reads: 0, deletes: [] as string[],
    readBarrier: Promise.resolve(), deleteBarrier: Promise.resolve(),
    firstPage,
    secondPage: [{ postId: "older", username: "casey" }] as SavedPost[],
  };
  const origin = new URL(baseURL).origin;
  await page.context().route("**/*", async route => {
    const req = route.request();
    const url = new URL(req.url());
    const send = (json: unknown, status = 200) => route.fulfill({ json, status, headers: cors });
    if (url.origin === origin) return route.continue();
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
    if (url.pathname === "/discover" || url.pathname === "/feed") return send({ posts: [] });
    const token = req.headers().authorization;
    if (!token) return send({}, 401);
    const second = token === "Bearer other-token";
    if (url.pathname === "/me") return send({ status: "ready", user: second ? other : viewer });
    if (url.pathname === "/me/saved") {
      if (second) return send({ saved: [{ postId: "second", username: "bea", caption: "Second account" }] });
      state.reads++;
      await state.readBarrier;
      if (state.get !== 200) return send({}, state.get);
      return send(url.searchParams.has("cursor")
        ? { saved: state.secondPage }
        : { saved: state.firstPage, nextCursor: "next" });
    }
    if (url.pathname === "/posts/first/saved" && req.method() === "DELETE") {
      state.deletes.push(token);
      await state.deleteBarrier;
      return send({}, state.remove);
    }
    return route.abort();
  });
  await page.addInitScript(id => {
    const key = "orbit:editorial:v1:" + id;
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ "orbit-1": { saved: true } }));
  }, viewer.userId);
  await login(page, "/saved/");
  await expect(page.getByText(first.caption)).toBeVisible();
  return state;
}

async function expectPrivateCardsGone(page: Page) {
  await expect(page.getByText(first.caption)).toHaveCount(0);
  await expect(page.locator('img[src*="private=first"]')).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Open post by @(alex|casey)/ })).toHaveCount(0);
}

test("idle Saved redacts expired private cards across pages without renewing the library", async ({ page, baseURL }) => {
  await page.clock.install();
  const expires = Math.floor(Date.now() / 1000) + 60;
  const signed = (image: string, at = expires) => baseURL + "/editorial/" + image + ".webp?Expires=" + at;
  const api = await library(page, baseURL!, [
    { ...first, visibility: "MEMBERS", thumbnail: signed("01") },
    { postId: "public", username: "river", visibility: "PUBLIC", thumbnail: signed("02"), caption: "Public archive" },
  ]);
  api.secondPage = [
    { postId: "older", username: "casey", visibility: "FOLLOWERS", thumbnail: signed("03", expires + 60), caption: "Second preview" },
    { postId: "old", username: "chris", thumbnail: signed("04", expires - 120), caption: "Stale response" },
    { postId: "bad", username: "lee", visibility: "MEMBERS", caption: "Missing cover" },
  ];
  await page.getByRole("button", { name: "Load more" }).tap();
  const older = page.getByRole("link", { name: /Open post by @casey/ });
  const alex = page.getByRole("link", { name: /Open post by @alex/ });
  await expect(older).toContainText("Second preview");
  await expect(alex.locator("img")).toBeVisible();
  await expect(page.getByText("Stale response")).toHaveCount(0);
  await expect(page.getByText("Missing cover")).toHaveCount(0);
  await expect(page.locator('img[src*="04.webp?Expires="]')).toHaveCount(0);
  await page.clock.fastForward(65_000);
  await expect(alex.locator("img")).toHaveCount(0);
  await expect(page.getByText(first.caption)).toHaveCount(0);
  await expect(alex).not.toHaveAccessibleName(new RegExp(first.caption));
  await expect(alex).toContainText("Open to check access");
  await expect(alex).toHaveAttribute("href", "/profiles/alex/posts/first/");
  await expect(older).toContainText("Second preview");
  await page.getByRole("button", { name: "List view" }).tap();
  await page.clock.fastForward(65_000);
  await expect(older.locator("img")).toHaveCount(0);
  await expect(older).not.toHaveAccessibleName(/Second preview/);
  await expect(page.getByText("Second preview")).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Public archive/ }).locator("img")).toBeVisible();
  await expect(page.getByText("@miareyes")).toBeVisible();
  expect(api.reads).toBe(2);
  await page.getByRole("button", { name: /Remove @alex/ }).tap();
  await expect(alex).toHaveCount(0);
  expect(api.deletes).toHaveLength(1);
});

test("Saved redacts on wake before timers run and restores a preview only after a new check", async ({ page, baseURL }) => {
  await page.clock.install();
  const expires = Math.floor(Date.now() / 1000) + 60;
  const cover = baseURL + first.thumbnail + "&Expires=";
  const api = await library(page, baseURL!, [
    { ...first, visibility: "SIGNED_IN", thumbnail: cover + expires },
  ]);
  await page.clock.setSystemTime(new Date((expires + 1) * 1000));
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await expect(page.getByText(first.caption)).toHaveCount(0);
  await expect(page.locator('img[src*="private=first"]')).toHaveCount(0);
  expect(api.reads).toBe(1);
  api.firstPage = [{ ...first, visibility: "SIGNED_IN", thumbnail: cover + (expires + 240) }];
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByText(first.caption)).toBeVisible();
  await expect(page.locator('img[src*="private=first"]')).toHaveAttribute("src", cover + (expires + 240));
  expect(api.reads).toBe(2);
});

test("a denied refresh clears all remote pages, with no private cards during revalidation", async ({ page, baseURL }) => {
  const api = await library(page, baseURL!);
  await page.getByRole("button", { name: "Load more" }).tap();
  await expect(page.getByText("@casey")).toBeVisible();
  const delayed = barrier();
  api.readBarrier = delayed.promise;
  api.get = 403;
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  try {
    await expect.poll(() => api.reads).toBe(3);
    await expectPrivateCardsGone(page);
  } finally {
    delayed.resolve();
  }
  await expect(page.getByRole("main").getByRole("alert")).toContainText("verify access");
  await expectPrivateCardsGone(page);
  await page.getByRole("button", { name: /Remove @miareyes/ }).tap();
  await expect(page.getByText("@miareyes")).toHaveCount(0);
  expect(api.deletes).toEqual([]);
  api.get = 200;
  await page.getByRole("button", { name: "Check access again" }).tap();
  await expect(page.getByText(first.caption)).toBeVisible();
  await expect(page.getByText("@casey")).toHaveCount(0);
});

test("denied removal hides private cards and allows local Originals to stay accessible", async ({ page, baseURL }) => {
  const api = await library(page, baseURL!);
  const removal = barrier();
  const refresh = barrier();
  api.deleteBarrier = removal.promise;
  api.readBarrier = refresh.promise;
  api.remove = 401;
  await page.getByRole("button", { name: /Remove @alex/ }).tap();
  await expect.poll(() => api.deletes).toEqual(["Bearer mock-id-token"]);
  const aborted = page.waitForEvent("requestfailed", req => req.method() === "GET" && req.url().endsWith("/me/saved"));
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(() => api.reads).toBe(2);
  removal.resolve();
  try {
    await expect(page.getByRole("main").getByRole("alert")).toContainText("verify access");
    await aborted;
  } finally {
    refresh.resolve();
  }
  await expectPrivateCardsGone(page);
  await expect(page.getByText("@miareyes")).toBeVisible();
  await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(0);
  await page.getByRole("button", { name: "Check access again" }).tap();
  await expect(page.getByText(first.caption)).toBeVisible();
  expect(api.deletes).toEqual(["Bearer mock-id-token"]);
});

test("transient errors allow retrying pagination and removal", async ({ page, baseURL }) => {
  const api = await library(page, baseURL!);
  api.get = 503;
  await page.getByRole("button", { name: "Load more" }).tap();
  await expect(page.getByText(first.caption)).toBeVisible();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Couldn’t load");
  api.get = 200;
  await page.getByRole("button", { name: "Try again" }).tap();
  await expect(page.getByText("@casey")).toBeVisible();
  api.remove = 503;
  const remove = page.getByRole("button", { name: /Remove @alex/ });
  await remove.tap();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Try again");
  api.remove = 200;
  await remove.tap();
  await expect(page.getByText(first.caption)).toHaveCount(0);
  await expect(page.getByText("@casey")).toBeVisible();
});

test("a late denial cannot lock the next account after a sign-in from another tab", async ({ page, baseURL }) => {
  const api = await library(page, baseURL!);
  const delayed = barrier();
  api.deleteBarrier = delayed.promise;
  api.remove = 403;
  await page.getByRole("button", { name: /Remove @alex/ }).tap();
  await expect.poll(() => api.deletes).toEqual(["Bearer mock-id-token"]);
  const tab = await page.context().newPage();
  await tab.goto("/");
  await tab.getByRole("button", { name: "More", exact: true }).click();
  await tab.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("main").getByRole("link", { name: "Sign in" })).toBeVisible();
  await expectPrivateCardsGone(page);
  api.switched = true;
  await tab.goto("/auth/?next=%2F");
  await tab.getByLabel("Email address").fill(other.email);
  await tab.getByLabel("Password", { exact: true }).fill("example-password");
  await tab.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.bringToFront();
  await expect(page.getByText("Second account")).toBeVisible();
  const response = page.waitForResponse(res => res.request().method() === "DELETE");
  delayed.resolve();
  await (await response).finished();
  await expect(page.getByRole("button", { name: /Remove @bea/ })).toBeEnabled();
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  await expectPrivateCardsGone(page);
});
