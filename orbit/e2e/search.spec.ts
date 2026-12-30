import { expect, test, type Page } from "./local-test";

const aria = { profileId: "p_aria", username: "aria", displayName: "Aria Kim", bio: "Photographer" };
const arlo = { profileId: "p_arlo", username: "arlo", displayName: "Arlo Ray", bio: "" };
const headers = { "access-control-allow-origin": "*" };
const input = (page: Page) => page.getByRole("textbox", { name: "Search creators and posts" });

type Result = { status?: number; json: unknown };

async function mockSearch(page: Page, respond: (q: string, cursor: string) => Result | Promise<Result>) {
  const requests: string[] = [];
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/creators/search")) {
      const q = url.searchParams.get("q") ?? "";
      const cursor = url.searchParams.get("cursor") ?? "";
      requests.push(cursor ? q + "/" + cursor : q);
      const result = await respond(q, cursor);
      return route.fulfill({ headers, ...result });
    }
    if (url.pathname.endsWith("/discover")) return route.fulfill({ headers, json: { posts: [] } });
    if (url.hostname === "127.0.0.1") return route.continue();
    return route.abort();
  });
  return requests;
}

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test("rapid typing after rotation preserves every letter without replaying intermediate URLs", async ({ page }) => {
  await mockSearch(page, () => ({ json: { profiles: [] } }));
  // Count native writes beneath the App Router, including its own commits.
  await page.addInitScript(() => {
    const original = History.prototype.replaceState;
    History.prototype.replaceState = function (data, unused, url) {
      if (url && location.pathname === "/explore/") {
        const term = new URL(url, location.href).searchParams.get("q");
        if (term) performance.mark("query:" + term);
      }
      return original.call(this, data, unused, url);
    };
  });
  await page.setViewportSize({ width: 874, height: 402 });
  await page.goto("/explore/");
  const field = input(page);
  await expect(field).toHaveAttribute("autocorrect", "off");
  await field.tap();
  await field.blur();
  await page.setViewportSize({ width: 402, height: 874 });
  await field.tap();
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("Emulation.setCPUThrottlingRate", { rate: 6 });
    await page.keyboard.type("miareyes", { delay: 9 });
    await page.keyboard.press("Enter");
    await expect(field).toHaveValue("miareyes");
    await expect(page).toHaveURL("/explore/?q=miareyes");
    await expect(page.getByRole("link", { name: /^Mia Reyes @miareyes/ })).toBeVisible();
  } finally {
    await session.detach();
  }
  const writes = await page.evaluate(() => performance.getEntriesByType("mark")
    .map(entry => entry.name).filter(name => name.startsWith("query:")));
  expect([...new Set(writes)]).toEqual(["query:miareyes"]);
  expect(writes.length).toBeLessThanOrEqual(2);
  await page.reload();
  await expect(field).toHaveValue("miareyes");
});

test("editing in the middle preserves the caret and incomplete composition stays off the URL", async ({ page }) => {
  await mockSearch(page, () => ({ json: { profiles: [] } }));
  await page.goto("/explore/?q=mareyes");
  const field = input(page);
  await field.focus();
  await field.evaluate((el: HTMLInputElement) => el.setSelectionRange(1, 1));
  await page.keyboard.type("i");
  await expect(page).toHaveURL("/explore/?q=miareyes");
  await expect(field).toBeFocused();
  expect(await field.evaluate((el: HTMLInputElement) => el.selectionStart)).toBe(2);
  await page.getByRole("button", { name: "Clear search" }).tap();
  await expect(page).toHaveURL("/explore/");
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("Input.imeSetComposition", { text: "やま", selectionStart: 2, selectionEnd: 2 });
    await expect(field).toHaveValue("やま");
    await page.waitForTimeout(400);
    await expect(page).toHaveURL("/explore/");
    await session.send("Input.insertText", { text: "山" });
    await expect(field).toHaveValue("山");
    await expect(page).toHaveURL("/explore/?q=%E5%B1%B1");
  } finally {
    await session.detach();
  }
});

test("Explore keeps text entered as soon as the search field appears", async ({ page }) => {
  await mockSearch(page, () => ({ json: { profiles: [] } }));
  let release!: () => void;
  const scripts = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/_next/static/**/*.js*", async route => {
    await scripts;
    await route.fallback();
  });
  const field = input(page);
  await page.goto("/explore/", { waitUntil: "commit" });
  await page.waitForFunction(() => document.readyState !== "loading");
  // Next dev can show the field before hydration. The static export mounts it in JS.
  const prerendered = await field.isVisible();
  if (prerendered) await field.pressSequentially("M");
  release();
  if (!prerendered) await field.pressSequentially("M");
  await expect(page).toHaveURL("/explore/?q=M");
  await field.pressSequentially("ia");
  await expect(field).toHaveValue("Mia");
  await expect(page).toHaveURL("/explore/?q=Mia");
});

test("early link taps save the draft and URL navigation overrides an unfinished edit", async ({ page }) => {
  await mockSearch(page, () => ({ json: { profiles: [] } }));
  await page.goto("/explore/");
  const field = input(page);
  await field.pressSequentially("Mia");
  await page.getByRole("link", { name: "Creators", exact: true }).tap();
  await expect(page).toHaveURL("/explore/?view=creators&q=Mia");
  await page.goBack();
  await expect(page).toHaveURL("/explore/?q=Mia");
  await expect(field).toHaveValue("Mia");
  await field.pressSequentially("x");
  await page.evaluate(() => history.replaceState(null, "", "/explore/?q=surf"));
  await expect(field).toHaveValue("surf");
  await page.waitForTimeout(400);
  await expect(page).toHaveURL("/explore/?q=surf");
  await field.pressSequentially("er");
  await field.blur();
  await expect(page).toHaveURL("/explore/?q=surfer");
  await page.getByRole("button", { name: "Clear search" }).tap();
  await page.reload();
  await expect(page).toHaveURL("/explore/");
  await expect(field).toHaveValue("");
});

test("typed searches replace the current URL, surviving result navigation, Back and reload without Return", async ({ page }) => {
  await mockSearch(page, () => ({ json: { profiles: [] } }));
  await page.goto("/explore/?search=1");
  const field = input(page);
  await expect(field).toBeFocused();
  const history = await page.evaluate(() => window.history.length);
  const routeReads: string[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname === "/explore/" && url.searchParams.has("_rsc")) routeReads.push(url.search);
  });
  await field.pressSequentially("sunset");
  await field.press("Enter");
  await expect(page).toHaveURL("/explore/?q=sunset");
  await expect(field).not.toBeFocused();
  await expect(page.getByRole("link", { name: /@kaiellis · One more wave/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /@miareyes · Still chasing/ })).toBeVisible();
  await page.getByRole("button", { name: "Clear search" }).tap();
  await expect(page).toHaveURL("/explore/");
  await expect(field).toBeFocused();
  await field.pressSequentially("Mia");
  await expect(page).toHaveURL("/explore/?q=Mia");
  await expect(field).toBeFocused();
  expect(await page.evaluate(() => window.history.length)).toBe(history);
  expect(routeReads).toEqual([]);
  const camera = page.getByRole("link", { name: /@miareyes · The camera/ });
  await camera.tap();
  await expect(page).toHaveURL("/?post=orbit-10");
  await page.goBack();
  await expect(page).toHaveURL("/explore/?q=Mia");
  await expect(field).toHaveValue("Mia");
  await page.reload();
  await expect(field).toHaveValue("Mia");
  await expect(field).not.toBeFocused();
  await expect(camera).toBeVisible();
});

test("filter navigation restores the right text and clearing keeps only the active filter", async ({ page }) => {
  const requests = await mockSearch(page, () => ({ json: { profiles: [] } }));
  await page.goto("/explore/?topic=Travel");
  const field = input(page);
  await field.fill("lemons");
  await expect(page).toHaveURL("/explore/?topic=Travel&q=lemons");
  await page.getByRole("link", { name: "Outdoors", exact: true }).tap();
  await expect(page).toHaveURL("/explore/?topic=Outdoors&q=lemons");
  await field.fill("Oʻahu surf");
  await expect(page.getByRole("link", { name: /@kaiellis · One more wave/ })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL("/explore/?topic=Travel&q=lemons");
  await expect(field).toHaveValue("lemons");
  await page.goForward();
  await expect(field).toHaveValue("Oʻahu surf");
  await page.getByRole("button", { name: "Clear search" }).tap();
  await expect(page).toHaveURL("/explore/?topic=Outdoors");
  await page.reload();
  await expect(field).toHaveValue("");
  expect(requests).toEqual([]);
});

test("matching handles keep a live creator distinct from an Orbit Original", async ({ page }) => {
  await mockSearch(page, () => ({ json: { profiles: [
    { profileId: "p_mia", username: "miareyes", displayName: "Mia Reyes", bio: "" },
  ] } }));
  await page.goto("/explore/?view=creators&q=miareyes");
  const live = page.getByRole("link", { name: "Mia Reyes @miareyes", exact: true });
  const original = page.getByRole("link", { name: "Mia Reyes @miareyes Orbit Original", exact: true });
  await expect(live).toHaveAttribute("href", "/profiles/miareyes/");
  await expect(original).toHaveAttribute("href", "/explore/?creator=miareyes");
  await expect(original.getByText("Orbit Original")).toBeInViewport({ ratio: 1 });
});

test("an Original profile opens Orbit creation with its artist selected on a narrow phone", async ({ page }) => {
  const requests = await mockSearch(page, () => ({ json: { profiles: [] } }));
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/explore/?creator=miareyes");
  const main = page.getByRole("main");
  await expect(main.getByText("Mia Reyes", { exact: true })).toHaveCount(1);
  await expect(main.locator('a[href^="/?post="] img')).toHaveCount(2);
  await main.getByRole("button", { name: "Follow", exact: true }).tap();
  const followed = main.getByRole("button", { name: /Following/ });
  const add = main.getByRole("link", { name: "Add to orbit" });
  await expect(followed).toBeInViewport({ ratio: 1 });
  await expect(add).toHaveAttribute("href", "/orbits/?original=miareyes");
  await expect(add).toBeInViewport({ ratio: 1 });
  expect((await followed.boundingBox())!.y).toBe((await add.boundingBox())!.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await add.tap();
  await expect(page).toHaveURL("/orbits/?original=miareyes");
  await main.getByRole("button", { name: "New orbit" }).tap();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Remove Mia Reyes" })).toBeVisible();
  expect(requests).toEqual([]);
});

test("normalizes a mobile handle, debounces typing and clears old results immediately", async ({ page }) => {
  const requests = await mockSearch(page, () => ({ json: { profiles: [aria] } }));
  await page.goto("/explore/?view=creators");
  const field = input(page);
  await field.fill(" @A");
  await field.fill(" @Ar");
  await field.fill(" @Ari ");
  const creator = page.getByRole("link", { name: "Aria Kim @aria" });
  await expect(creator).toHaveAttribute("href", "/profiles/aria/");
  await expect(creator).toBeInViewport({ ratio: 1 });
  expect(requests).toEqual(["ari"]);
  await field.fill("a");
  await expect(creator).toHaveCount(0);
  await field.fill("two words");
  await expect(page.getByText("No matches here")).toBeVisible();
  // Wait past the debounce so disabled requests would be observable.
  await page.waitForTimeout(400);
  expect(requests).toEqual(["ari"]);
  await page.getByRole("button", { name: "Clear search" }).tap();
  await expect(field).toHaveValue("");
});

test("topic filters suppress directory lookups while a creators-only search supports pagination", async ({ page }) => {
  const requests = await mockSearch(page, (_q, cursor) => cursor
    ? { json: { profiles: [aria, arlo], nextCursor: "aria" } }
    : { json: { profiles: [aria], nextCursor: "aria" } });
  await page.goto("/explore/?topic=Travel&q=ar");
  await expect(input(page)).toHaveValue("ar");
  await page.waitForTimeout(450);
  expect(requests).toEqual([]);
  await page.getByRole("link", { name: "Creators", exact: true }).tap();
  const next = page.getByRole("button", { name: "Load more creators" });
  await next.tap();
  await expect(page.getByRole("link", { name: "Arlo Ray @arlo" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Aria Kim @aria" })).toHaveCount(1);
  await expect(next).toHaveCount(0);
  expect(requests).toEqual(["ar", "ar/aria"]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("initial and next-page errors retry only the failed page and keep earlier matches", async ({ page }) => {
  let attempt = 0;
  const requests = await mockSearch(page, () => {
    switch (++attempt) {
      case 1: return { json: { unexpected: "missing profiles" } };
      case 2: return { json: { profiles: [aria], nextCursor: "aria" } };
      case 3: return { status: 503, json: {} };
      default: return { json: { profiles: [arlo] } };
    }
  });
  await page.goto("/explore/?q=ar");
  const retry = page.getByRole("button", { name: "Retry search" });
  await retry.tap();
  await page.getByRole("button", { name: "Load more creators" }).tap();
  await expect(retry).toBeVisible();
  await expect(page.getByRole("link", { name: "Aria Kim @aria" })).toBeVisible();
  await retry.tap();
  await expect(page.getByRole("link", { name: "Arlo Ray @arlo" })).toBeVisible();
  await expect(retry).toHaveCount(0);
  expect(requests).toEqual(["ar", "ar", "ar/aria", "ar/aria"]);
});

test("a slow previous prefix cannot replace a newer result", async ({ page }) => {
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const requests = await mockSearch(page, async q => {
    if (q === "ari") await delayed;
    return { json: { profiles: q === "ari" ? [aria] : [arlo] } };
  });
  await page.goto("/explore/?q=ari");
  await expect.poll(() => requests.length).toBe(1);
  await input(page).fill("arl");
  const current = page.getByRole("link", { name: "Arlo Ray @arlo" });
  await expect(current).toBeVisible();
  release();
  await expect(page.getByRole("link", { name: "Aria Kim @aria" })).toHaveCount(0);
  await expect(current).toBeVisible();
  expect(requests).toEqual(["ari", "arl"]);
});
