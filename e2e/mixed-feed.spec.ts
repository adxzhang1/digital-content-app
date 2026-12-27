import { expect, test, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });

const artist = { profileId: "p_aria", username: "aria", displayName: "Aria Kim" };

function live(index: number) {
  return {
    postId: "post_" + index, profileId: artist.profileId, profile: artist, visibility: "FOLLOWERS",
    status: "READY", locked: true, caption: "", publicPreview: "Edition " + index,
    media: [], mediaCount: 1, likeCount: 0, createdAt: "2026-01-01T00:00:00.000Z",
  };
}

async function mockPages(page: Page, baseURL: string | undefined) {
  const origin = new URL(baseURL!).origin;
  const requests: string[] = [];
  await page.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    if (["identitytoolkit.googleapis.com", "securetoken.googleapis.com"].includes(url.hostname)) {
      return mockIdentity(route);
    }
    const send = (json: unknown) => route.fulfill({ json, headers: cors });
    if (request.method() === "OPTIONS") return send({});
    if (url.pathname === "/me") return send({ status: "ready", user: viewer });
    if (url.pathname === "/me/orbits") return send({
      orbits: [{ orbitId: "1", title: "Both", profileIds: ["orbit-miareyes", artist.profileId] }],
      profiles: [artist],
    });
    if (url.pathname === "/subscriptions/profile/p_aria") return send({ subscribed: false });
    if (url.pathname === "/feed" || url.pathname === "/discover") {
      const cursor = url.searchParams.get("cursor");
      requests.push(url.pathname + url.search);
      if (cursor) return send({ posts: [live(2), live(3)] });
      if (url.searchParams.has("orbitId")) return send({ posts: [], nextCursor: "second" });
      return send({ posts: [live(1), live(2)], nextCursor: "second" });
    }
    return route.abort();
  });
  return requests;
}

test("Explore appends the next live page below the existing gallery", async ({ page, baseURL }) => {
  const requests = await mockPages(page, baseURL);
  await page.goto("/explore/");
  const cards = page.locator('main a[href^="/?post="], main a[href*="/posts/"]');
  await expect(cards).toHaveCount(17);
  const links = () => cards.evaluateAll(items => items.map(item => item.getAttribute("href")));
  const before = await links();
  expect(before.slice(0, 3)).toEqual(["/profiles/aria/posts/post_1/", "/profiles/aria/posts/post_2/", "/?post=orbit-7"]);
  await page.getByRole("button", { name: "Load more" }).tap();
  await expect(cards).toHaveCount(18);
  expect(await links()).toEqual([...before, "/profiles/aria/posts/post_3/"]);
  expect(requests).toEqual(["/discover", "/discover?cursor=second"]);
});

test("an empty first Orbit page shows selected Originals and appends later work", async ({ page, baseURL }) => {
  const requests = await mockPages(page, baseURL);
  await login(page, "/?orbit=1");
  await expect(page.getByRole("article")).toContainText("Still chasing");
  await expect(page.getByLabel("Post position")).toHaveAttribute("max", "4");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("article")).toContainText("The camera that comes everywhere");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("article")).toContainText("Edition 2");
  expect(requests).toEqual(["/feed?orbitId=1", "/feed?orbitId=1&cursor=second"]);
});

test("Following keeps local follows in place across a repeated live post", async ({ page, baseURL }) => {
  const requests = await mockPages(page, baseURL);
  await login(page, "/explore/?creator=miareyes");
  await page.getByRole("button", { name: "Follow", exact: true }).tap();
  await expect(page.getByRole("button", { name: /Following/ })).toBeVisible();
  await page.goto("/?tab=following");
  await expect(page.getByRole("article")).toContainText("Edition 1");
  await expect(page.getByLabel("Post position")).toHaveAttribute("max", "4");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByLabel("Post position")).toHaveAttribute("max", "5");
  for (const text of ["Still chasing", "The camera that comes everywhere", "Edition 3"]) {
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("article")).toContainText(text);
  }
  expect(requests).toEqual(["/feed?following=true", "/feed?following=true&cursor=second"]);
});
