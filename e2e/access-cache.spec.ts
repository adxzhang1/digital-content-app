import { expect, test, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

const caption = "Members of the field crew only";
const profile = {
  profileId: "creator", username: "mira", displayName: "Mira Cruz",
  counts: { posts: 1, likes: "8" },
};

async function createFixture(page: Page, baseURL: string) {
  const origin = new URL(baseURL).origin;
  const viewerState = {
    follows: true,
    failReload: false,
    denied: 0,
    deleted: false,
    staleFeed: false,
    adjacent: false,
    mixed: false,
    member: true,
    followerChecks: 0,
    expires: Math.floor(Date.now() / 1000) + 3600,
    listReads: 0,
    detailReads: 0,
    publicReads: 0,
    insightReads: 0,
  };
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    if (["identitytoolkit.googleapis.com", "securetoken.googleapis.com"].includes(url.hostname)) {
      return mockIdentity(route);
    }
    const send = (json: unknown, status = 200) => route.fulfill({ status, json, headers: cors });
    if (request.method() === "OPTIONS") return send({});
    const locked = !(viewerState.mixed ? viewerState.member : viewerState.follows) || !request.headers().authorization;
    const media = {
      mediaId: "limited", position: 0, type: "IMAGE",
      url: origin + "/editorial/01.webp?private-preview=1&Expires=" + viewerState.expires,
    };
    const summary = {
      profileId: "creator", postId: "invitation", visibility: viewerState.mixed ? "MEMBERS" : "FOLLOWERS",
      createdAt: "2026-07-03T16:42:00Z",
      status: "READY", caption: locked ? "" : caption, likeCount: 8,
      mediaCount: 1, locked, thumbnail: locked ? null : media,
    };
    const detail = { ...summary, liked: false, saved: false, media: locked ? [] : [media] };
    switch (url.pathname) {
      case "/me": return send({ status: "ready", user: viewer });
      case "/profiles/tester": return send({ profile: { ...viewer, counts: { posts: 0, likes: "0" } } });
      case "/profiles/tester/posts": return send({ posts: [] });
      case "/me/memberships": return send({ enabled: false, memberships: [], creatorStatus: "disabled" });
      case "/me/insights":
        viewerState.insightReads++;
        return send({ asOf: new Date().toISOString(), partial: false, posts: [] });
      case "/profiles/mira": return send({ profile });
      case "/subscriptions/profile/creator":
        if (request.method() === "DELETE") viewerState.follows = false;
        if (request.method() === "PUT") viewerState.follows = true;
        return send({ subscribed: viewerState.follows });
      case "/billing/creators/creator": return send({ enabled: false });
      case "/profiles/mira/posts":
      case "/public/profiles/mira/posts":
        viewerState.listReads++;
        if (viewerState.denied) return send({}, viewerState.denied);
        return viewerState.failReload ? send({}, 503) : send({ posts: [
          summary,
          ...(viewerState.mixed ? [{ ...summary, postId: "crew", visibility: "FOLLOWERS" }] : []),
        ] });
      case "/discover":
      case "/feed":
        if (url.pathname === "/discover") viewerState.publicReads++;
        if (viewerState.staleFeed) media.url = origin + "/editorial/01.webp?Expires=1";
        if (viewerState.failReload) return send({}, 503);
        return send({ posts: [
          { ...detail, profile },
          ...(viewerState.adjacent ? [{ ...detail, profile, postId: "neighbor" }] : []),
          ...(viewerState.mixed ? [{ ...detail, profile, postId: "crew", visibility: "FOLLOWERS" }] : []),
        ] });
      case "/profiles/mira/posts/crew":
        viewerState.followerChecks++;
        return viewerState.follows ? send({ post: {
          ...detail, visibility: "FOLLOWERS", postId: "crew", caption: "Independent follow", media: [media], locked: false,
        } }) : send({ code: "POST_LOCKED", profileId: profile.profileId, visibility: "FOLLOWERS" }, 403);
      case "/profiles/mira/posts/invitation":
      case "/public/profiles/mira/posts/invitation":
        viewerState.detailReads++;
        if (viewerState.denied) return send({}, viewerState.denied);
        if (viewerState.failReload) return send({}, 503);
        if (viewerState.deleted) return send({}, 404);
        return locked
          ? send({ code: "POST_LOCKED", profileId: profile.profileId, visibility: summary.visibility }, 403)
          : send({ post: detail });
      default: return route.abort();
    }
  });
  return viewerState;
}

const privateImage = (page: Page) => page.locator('img[src*="private-preview"]');
const unfollow = (page: Page) => page.getByTitle("Unfollow @mira").click();

test("a successful unfollow removes protected profile data even when the reload fails", async ({ page, baseURL }) => {
  const fixture = await createFixture(page, baseURL!);
  await login(page, "/profiles/mira/");
  await expect(privateImage(page)).toBeVisible();
  fixture.failReload = true;
  await unfollow(page);
  await expect(page.getByText(/Couldn’t load posts/)).toBeVisible();
  await expect(page.getByText(caption)).toHaveCount(0);
  await expect(privateImage(page)).toHaveCount(0);
  fixture.failReload = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("Followers only")).toBeVisible();
});

test("a failed feed refresh after unfollow cannot restore the active photo", async ({ page, baseURL }) => {
  const fixture = await createFixture(page, baseURL!);
  await login(page, "/");
  await expect(privateImage(page)).toBeVisible();
  fixture.failReload = true;
  await unfollow(page);
  await expect(page.getByRole("button", { name: "Retry live feed" })).toBeVisible();
  await expect(privateImage(page)).toHaveCount(0);
  await expect(page.getByText(caption)).toHaveCount(0);
});

test("renewal that loses access redacts the active post and its contents listing", async ({ page, baseURL }) => {
  const fixture = await createFixture(page, baseURL!);
  await page.clock.install();
  fixture.expires = Math.floor(Date.now() / 1000) + 95;
  fixture.adjacent = true;
  await login(page, "/");
  await expect(privateImage(page)).toHaveCount(2);
  fixture.follows = false;
  await page.clock.fastForward(40_000);
  await expect(page.getByRole("heading", { name: "Followers only" })).toBeVisible();
  await expect(privateImage(page)).toHaveCount(0);
  await expect(page.getByRole("article").getByRole("button", { name: "Follow", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open contents" }).click();
  const current = page.getByRole("dialog").locator('[aria-current="true"]');
  await expect(current).toContainText("Followers only");
  await expect(page.getByRole("dialog")).not.toContainText(caption);
  await expect(page.getByText("Invalid Date")).toHaveCount(0);
  expect(fixture.detailReads).toBe(1);
});

test("sign-out and browser Back use the public view for the same creator", async ({ page, baseURL }) => {
  const fixture = await createFixture(page, baseURL!);
  await login(page, "/profiles/mira/");
  await expect(privateImage(page)).toBeVisible();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/");
  await expect.poll(() => fixture.publicReads).toBeGreaterThan(0);
  await expect(privateImage(page)).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL("/profiles/mira/");
  await expect(page.getByText("Followers only")).toBeVisible();
  await expect(privateImage(page)).toHaveCount(0);
  await expect(page.getByText(caption)).toHaveCount(0);
});

for (const follows of [true, false]) {
  test(`member expiry hides follower previews until selected, independent follow ${follows}`, async ({ page, baseURL }) => {
    const fixture = await createFixture(page, baseURL!);
    await page.clock.install();
    fixture.expires = Math.floor(Date.now() / 1000) + 95;
    fixture.mixed = true;
    fixture.follows = follows;
    await login(page, "/");
    await expect(privateImage(page)).toHaveCount(2);
    fixture.member = false;
    fixture.expires += 3600;
    await page.clock.fastForward(40_000);
    const card = page.getByRole("article");
    await expect(card.getByRole("heading", { name: "Members only" })).toBeVisible();
    await expect(privateImage(page)).toHaveCount(0);
    await expect(page.getByText(caption)).toHaveCount(0);
    await page.clock.fastForward(120_000);
    expect(fixture.followerChecks).toBe(0);
    await page.getByRole("button", { name: "Next post" }).click();
    if (follows) {
      await expect(card).toContainText("Independent follow");
      await expect(privateImage(page)).toHaveCount(1);
    } else {
      await expect(card.getByRole("heading", { name: "Followers only" })).toBeVisible();
      await expect(privateImage(page)).toHaveCount(0);
    }
    await page.clock.fastForward(120_000);
    expect(fixture.followerChecks).toBe(1);
    expect(fixture.detailReads).toBe(1);
  });
}

test("a profile viewer restores authorized follower media without replaying the list", async ({ page, baseURL }) => {
  const fixture = await createFixture(page, baseURL!);
  await page.clock.install();
  fixture.expires = Math.floor(Date.now() / 1000) + 95;
  fixture.mixed = true;
  await login(page, "/profiles/mira/posts/invitation/");
  await expect.poll(() => fixture.detailReads).toBe(1);
  await expect(privateImage(page).first()).toBeVisible();
  fixture.member = false;
  fixture.expires += 3600;
  await page.clock.fastForward(40_000);
  await expect(page.getByRole("heading", { name: "Members only" })).toBeVisible();
  await expect(privateImage(page)).toHaveCount(0);
  expect(fixture.followerChecks).toBe(0);
  await page.keyboard.press("PageDown");
  await expect(page).toHaveURL("/profiles/mira/posts/crew/");
  await expect(page.getByText("Independent follow")).toBeVisible();
  await expect(privateImage(page).first()).toBeVisible();
  await page.clock.fastForward(120_000);
  expect(fixture.listReads).toBe(1);
  expect(fixture.followerChecks).toBe(1);
  expect(fixture.detailReads).toBe(2);
});

for (const denied of [401, 403]) {
  test(`a ${denied} renewal drops the private feed and neighbors until a successful retry`, async ({ page, baseURL }) => {
    const fixture = await createFixture(page, baseURL!);
    await page.clock.install();
    fixture.expires = Math.floor(Date.now() / 1000) + 95;
    fixture.adjacent = true;
    await login(page, "/");
    await expect(privateImage(page)).toHaveCount(2);
    fixture.denied = denied;
    await page.clock.fastForward(40_000);
    const retry = page.getByRole("button", { name: "Retry live feed" });
    await expect(retry).toBeVisible();
    await expect(privateImage(page)).toHaveCount(0);
    await expect(page.getByText(caption)).toHaveCount(0);
    await expect(page.getByRole("link", { name: "@tester" })).toBeVisible();
    await page.clock.fastForward(180_000);
    expect(fixture.detailReads).toBe(1);

    fixture.denied = 0;
    fixture.expires += 3600;
    await retry.click();
    await expect(privateImage(page)).toHaveCount(2);
    await expect(retry).toHaveCount(0);
  });
}

test("a denied permalink stops before fetching details and can be checked again", async ({ page, baseURL }) => {
  const fixture = await createFixture(page, baseURL!);
  fixture.denied = 403;
  await login(page, "/profiles/mira/posts/invitation/");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("verify your access");
  await expect(privateImage(page)).toHaveCount(0);
  expect(fixture.listReads).toBe(1);
  expect(fixture.detailReads).toBe(0);
  fixture.denied = 0;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(privateImage(page).first()).toBeVisible();
});

test("a second tab's sign-out keeps a restored followers-only post hidden from the first frame", async ({ page, context, baseURL }) => {
  await createFixture(page, baseURL!);
  await login(page, "/");
  await expect(privateImage(page)).toBeVisible();
  await expect(page.getByText(caption).first()).toBeVisible();
  const other = await context.newPage();
  await createFixture(other, baseURL!);
  await other.goto("/");
  await expect(other.getByRole("link", { name: "@tester" })).toBeVisible();
  await other.getByRole("button", { name: "More", exact: true }).click();
  await page.evaluate(() => {
    // Route interception disables real Chrome bfcache. Restore at the instant
    // of a genuine cross-tab storage event, before Firebase's next poll.
    window.addEventListener("storage", event => {
      if (event.key !== "orbit:session:v1" || event.newValue !== null) return;
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      sessionStorage.setItem("restoredVisibility", getComputedStyle(document.body).visibility);
    });
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
  });
  await expect(privateImage(page)).toBeHidden();
  const reloaded = page.waitForEvent("domcontentloaded");
  await other.getByRole("button", { name: "Sign out" }).click();
  await reloaded;
  expect(await page.evaluate(() => sessionStorage.getItem("restoredVisibility"))).toBe("hidden");
  await expect(page.getByRole("heading", { name: "Followers only" })).toBeVisible();
  await expect(privateImage(page)).toHaveCount(0);
  await expect(page.getByText(caption)).toHaveCount(0);
});

test("an unreadable session marker starts a fresh check only on history return", async ({ page, baseURL }) => {
  await createFixture(page, baseURL!);
  await page.addInitScript(() => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function(key) {
      if (key === "orbit:session:v1") throw new DOMException("Blocked", "SecurityError");
      return read.call(this, key);
    };
  });
  await login(page, "/");
  await expect(privateImage(page)).toBeVisible();
  let loads = 0;
  page.on("domcontentloaded", () => loads++);
  const reloaded = page.waitForEvent("domcontentloaded");
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await reloaded;
  await expect(privateImage(page)).toBeVisible();
  expect(loads).toBe(1);
});

test("Studio checks insights again across a second tab's sign-out and sign-in", async ({ page, context, baseURL }) => {
  const fixture = await createFixture(page, baseURL!);
  await login(page);
  const insights = page.getByRole("button", { name: "Insights", exact: true });
  const report = page.getByRole("region", { name: "Post insights" });
  await insights.click();
  await expect(report).toBeVisible();
  expect(fixture.insightReads).toBe(1);

  const other = await context.newPage();
  await createFixture(other, baseURL!);
  await other.goto("/");
  await expect(other.getByRole("link", { name: "@tester" })).toBeVisible();
  await other.getByRole("button", { name: "More", exact: true }).click();
  await other.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("link", { name: "Create account" })).toBeVisible();
  await expect(report).toHaveCount(0);
  await login(other, "/");
  await page.bringToFront();
  await insights.click();
  await expect(report).toBeVisible();
  expect(fixture.insightReads).toBe(2);
});

test("a deleted post cannot stay visible through a stale feed after a failed renewal", async ({ page, baseURL }) => {
  const fixture = await createFixture(page, baseURL!);
  await page.clock.install();
  fixture.expires = Math.floor(Date.now() / 1000) + 95;
  await login(page, "/");
  await expect(privateImage(page)).toBeVisible();
  fixture.deleted = true;
  await page.clock.fastForward(40_000);
  await expect.poll(() => fixture.detailReads).toBe(1);
  await expect(privateImage(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Open contents" }).click();
  await expect(page.getByRole("dialog")).not.toContainText(caption);
});

test("an expired feed URL is renewed without spending a request on known-stale media", async ({ page, baseURL }) => {
  const fixture = await createFixture(page, baseURL!);
  fixture.staleFeed = true;
  const expired: string[] = [];
  page.on("request", request => {
    if (new URL(request.url()).searchParams.get("Expires") === "1") expired.push(request.url());
  });
  await login(page, "/");
  await expect(privateImage(page)).toBeVisible();
  expect(expired).toEqual([]);
  expect(fixture.detailReads).toBe(1);
});

for (const failure of ["unavailable", "expired"] as const) {
  test(`media renewal stops after ${failure} responses and retries on reconnect`, async ({ page, baseURL }) => {
    const fixture = await createFixture(page, baseURL!);
    await page.clock.install();
    fixture.expires = Math.floor(Date.now() / 1000) + 95;
    await login(page, "/");
    await expect(privateImage(page)).toBeVisible();
    fixture.failReload = failure === "unavailable";
    if (!fixture.failReload) fixture.expires = 1;
    const reads = fixture.failReload ? 1 : 2;
    await page.clock.fastForward(40_000);
    await expect.poll(() => fixture.detailReads).toBe(reads);
    await page.clock.fastForward(180_000);
    await page.clock.fastForward(180_000);
    expect(fixture.detailReads).toBe(reads);

    fixture.failReload = false;
    fixture.expires = Math.floor(Date.now() / 1000) + 3600;
    await page.evaluate(() => {
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
    });
    await expect(privateImage(page)).toHaveAttribute("src", new RegExp("Expires=" + fixture.expires));
    expect(fixture.detailReads).toBe(reads + 1);
  });
}

test("a repeated empty profile cursor cannot start an unbounded series of background reads", async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const reads: (string | null)[] = [];
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    if (url.pathname !== "/public/profiles/mira/posts") return route.abort();
    reads.push(url.searchParams.get("cursor"));
    const post = {
      profileId: "creator", postId: "limited", status: "READY", visibility: "MEMBERS", locked: true,
      caption: "", createdAt: "2026-07-03T16:42:00Z", mediaCount: 1, likeCount: 8, thumbnail: null,
    };
    return route.fulfill({ headers: cors, json: {
      posts: reads.length === 1 ? [post] : [],
      nextCursor: reads.length < 5 ? "again" : undefined,
    } });
  });
  await page.goto("/profiles/mira/posts/limited/");
  await expect(page.getByRole("heading", { name: "Members only" })).toBeVisible();
  await expect.poll(() => reads.length).toBeGreaterThanOrEqual(2);
  await page.getByRole("button", { name: "More options" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(reads).toEqual([null, "again"]);
});
