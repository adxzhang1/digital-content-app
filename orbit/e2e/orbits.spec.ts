import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: "block" });

const aria = { profileId: "p_aria", username: "aria", displayName: "Aria Kim" };
const rio = { profileId: "p_rio", username: "riokim", displayName: "Rio Kim" };
type Orbit = { orbitId: string; revision: string; title: string; theme: string; profileIds: string[] };

async function mockServices(page: Page, baseURL: string | undefined) {
  const origin = new URL(baseURL!).origin;
  const state = {
    account: viewer,
    // One private slot per test account. A stale revision must never overwrite it.
    shelves: new Map<string, Orbit>(),
    reads: [] as string[],
    writes: [] as unknown[],
    feeds: [] as (string | null)[],
  };
  await page.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    if (["identitytoolkit.googleapis.com", "securetoken.googleapis.com"].includes(url.hostname)) {
      return mockIdentity(route);
    }
    const send = (json: unknown, status = 200) => route.fulfill({ json, status, headers: cors });
    if (request.method() === "OPTIONS") return send({});
    if (url.pathname === "/discover") return send({ posts: [] });
    if (url.pathname === "/profiles/riokim") return send({ profile: rio });
    if (url.pathname === "/creators/search") {
      return send({ profiles: url.searchParams.get("q") === "aria" ? [aria] : [] });
    }
    if (url.pathname.startsWith("/me/orbits") && request.method() === "GET") {
      state.reads.push(state.account.userId);
    }
    if (!request.headers().authorization?.startsWith("Bearer ")) return send({}, 401);
    const owner = state.account.userId;
    const current = state.shelves.get(owner);
    if (url.pathname === "/me") return send({ status: "ready", user: state.account });
    if (url.pathname === "/me/subscriptions") return send({ profiles: [] });
    if (url.pathname === "/me/orbits" && request.method() === "GET") {
      const profiles = [aria, rio].filter(profile => current?.profileIds.includes(profile.profileId));
      return send({ orbits: current ? [current] : [], profiles });
    }
    if (url.pathname === "/me/orbits/1" && request.method() === "PUT") {
      const input = request.postDataJSON();
      state.writes.push(input);
      if (current?.revision !== input.revision) return send({}, 409);
      const orbit = { ...input, orbitId: "1", revision: randomUUID() };
      state.shelves.set(owner, orbit);
      return send({ orbit });
    }
    if (url.pathname === "/feed") {
      const slot = url.searchParams.get("orbitId");
      state.feeds.push(slot);
      const posts = current && slot === current.orbitId && current.profileIds.includes(aria.profileId) ? [{
        postId: "post_aria", profileId: aria.profileId, profile: aria, visibility: "FOLLOWERS",
        status: "READY", locked: true, caption: "", media: [], mediaCount: 1, likeCount: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
      }] : [];
      return send({ posts });
    }
    if (url.pathname === "/subscriptions/profile/p_aria") return send({ subscribed: false });
    return route.abort();
  });
  return state;
}

async function createGuestOrbit(page: Page) {
  await page.goto("/orbits/");
  await page.getByRole("button", { name: "New orbit" }).tap();
  const dialog = page.getByRole("dialog");
  const create = dialog.getByRole("button", { name: "Create orbit" });
  await dialog.getByLabel("Orbit name").fill("Weekend prints");
  await expect(create).toBeDisabled();
  await dialog.getByRole("button", { name: /@miareyes/ }).tap();
  await dialog.getByRole("button", { name: "ocean" }).tap();
  await create.tap();
  await expect(page.getByRole("link", { name: "Open Weekend prints" })).toBeVisible();
}

test("rapid creator taps keep their original targets as the selection fills and empties", async ({ page, baseURL }) => {
  await mockServices(page, baseURL);
  await page.goto("/orbits/");
  await page.getByRole("button", { name: "New orbit" }).tap();
  const dialog = page.getByRole("dialog");
  const mia = dialog.getByRole("button", { name: /@miareyes/ });
  const sofia = dialog.getByRole("button", { name: /@sofiarossi/ });
  // Capture both coordinates before the first tap. A locator-based tap
  // would follow the second row even if the editor moved it underneath us.
  async function point(row: Locator) {
    const box = (await row.boundingBox())!;
    return [box.x + box.width / 2, box.y + box.height / 2] as const;
  }
  const first = await point(mia);
  const third = await point(sofia);
  await page.touchscreen.tap(...first);
  await page.touchscreen.tap(...third);
  await expect(sofia).toHaveAttribute("aria-pressed", "true");
  await expect(mia).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByRole("button", { name: /@mileswest/ })).toHaveAttribute("aria-pressed", "false");
  expect(await point(sofia)).toEqual(third);
  await page.touchscreen.tap(...first);
  await page.touchscreen.tap(...third);
  await expect(dialog.getByText("0 / 8 creators")).toBeVisible();
  expect(await point(mia)).toEqual(first);
});

test("creator search clears for the next pick and keeps the editor above a mobile keyboard", async ({ page, baseURL }) => {
  await mockServices(page, baseURL);
  await page.goto("/orbits/");
  await page.getByRole("button", { name: "New orbit" }).tap();
  const dialog = page.getByRole("dialog");
  const search = dialog.getByRole("searchbox");
  const clear = dialog.getByRole("button", { name: "Clear creator search" });
  const save = dialog.getByRole("button", { name: "Create orbit" });
  await dialog.getByLabel("Orbit name").fill("Sunday stroll");
  await search.fill("kai");
  async function keyboard(height: number | null, top = 0) {
    await page.evaluate(({ height, top }) => {
      const viewport = window.visualViewport!;
      if (height === null) {
        Reflect.deleteProperty(viewport, "height");
        Reflect.deleteProperty(viewport, "offsetTop");
      } else {
        Object.defineProperty(viewport, "height", { configurable: true, value: height });
        Object.defineProperty(viewport, "offsetTop", { configurable: true, value: top });
      }
      viewport.dispatchEvent(new Event("resize"));
    }, { height, top });
  }
  const kai = dialog.getByRole("button", { name: /@kaiellis/ });
  for (const room of [404, 264, 220]) {
    await keyboard(room, 82);
    for (const item of [search, clear, kai, save]) {
      await expect(item).toBeInViewport({ ratio: 1 });
      const box = (await item.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(82);
      expect(box.y + box.height).toBeLessThanOrEqual(82 + room);
    }
  }
  await kai.tap();
  await expect(search).toBeFocused();
  await clear.tap();
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
  await search.fill("nia");
  const nia = dialog.getByRole("button", { name: /@niajames/ });
  // Safari can blur the field as it synthesizes the click after a touch.
  await search.evaluate(field => document.addEventListener("pointerup", () => field.blur(), { once: true }));
  await nia.tap();
  await expect(search).toBeFocused();
  const removeNia = dialog.getByRole("button", { name: "Remove Nia James" });
  await expect(removeNia).toBeHidden();
  await search.press("Enter");
  await expect(search).not.toBeFocused();
  // Safari can keep the keyboard height after blur, even across dialog opens.
  await expect(removeNia).toBeInViewport({ ratio: 1 });
  await keyboard(null);
  await nia.press("Space");
  await expect(nia).toBeFocused();
  await nia.press("Space");
  await expect(dialog.getByText("2 / 8 creators")).toBeVisible();

  await page.setViewportSize({ width: 874, height: 292 });
  await search.tap();
  await keyboard(114, 63);
  await expect(search).toBeFocused();
  const box = (await dialog.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(63);
  expect(box.y + box.height).toBeLessThanOrEqual(177);
  await expect(dialog.getByRole("button", { name: /@niajames/ })).toBeInViewport({ ratio: 1 });
  await expect(save).toBeInViewport({ ratio: 1 });
  await keyboard(0);
  await expect(search).not.toBeFocused();
  await keyboard(null);
  await expect(dialog.getByText(/Rotate to portrait/)).toBeInViewport({ ratio: 1 });
  await expect(search).toHaveValue("nia");
  await expect(clear).toBeInViewport({ ratio: 1 });
  await expect(save).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 320, height: 480 });
  await expect(dialog.getByText(/Rotate to portrait/)).toHaveCount(0);
  await expect(save).toBeInViewport({ ratio: 1 });
  await save.tap();
  await expect(page.getByRole("link", { name: "Open Sunday stroll" })).toBeVisible();
  await keyboard(230);
  await page.getByRole("button", { name: "Edit Sunday stroll" }).tap();
  await expect(dialog.getByRole("heading", { name: "Edit orbit" })).toBeVisible();
  await expect(removeNia).toBeInViewport({ ratio: 1 });
});

test("remixing from Add to orbit keeps the requested creator exactly once", async ({ page, baseURL }) => {
  await mockServices(page, baseURL);
  await page.goto("/orbits/?original=renaoki");
  await page.getByRole("button", { name: "Remix After hours" }).tap();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("3 / 8 creators")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Remove Ren Aoki" })).toHaveCount(1);
  await dialog.getByRole("button", { name: "Cancel" }).tap();
  await page.getByRole("button", { name: "Remix Golden hour" }).tap();
  await expect(dialog.getByText("4 / 8 creators")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Remove Ren Aoki" })).toHaveCount(1);
  await dialog.getByRole("button", { name: "Create orbit" }).tap();
  await expect(page).toHaveURL("/orbits/");
  await page.getByRole("button", { name: "Edit Golden hour" }).tap();
  await expect(dialog.getByRole("button", { name: /@renaoki/ })).toHaveAttribute("aria-pressed", "true");
});

test("guest edits that return to the saved orbit keep the local revision", async ({ page, baseURL }) => {
  await mockServices(page, baseURL);
  await createGuestOrbit(page);
  const saved = () => page.evaluate(() => localStorage.getItem("orbit:guest:orbits:v1"));
  const before = await saved();
  expect(before).toBeTruthy();
  await page.getByRole("button", { name: "Edit Weekend prints" }).tap();
  const dialog = page.getByRole("dialog");
  const save = dialog.getByRole("button", { name: "Save changes" });
  await expect(save).toBeDisabled();
  await dialog.getByLabel("Orbit name").fill("New name");
  await expect(save).toBeEnabled();
  await dialog.getByLabel("Orbit name").fill("  Weekend prints  ");
  await expect(save).toBeDisabled();
  await dialog.getByRole("button", { name: "lunar" }).tap();
  await expect(save).toBeEnabled();
  await dialog.getByRole("button", { name: "ocean" }).tap();
  await expect(save).toBeDisabled();
  await dialog.getByRole("searchbox").fill("ren");
  const ren = dialog.getByRole("button", { name: /@renaoki/ });
  await ren.tap();
  await expect(save).toBeEnabled();
  await ren.tap();
  await expect(save).toBeDisabled();
  await dialog.locator("form").evaluate((form: HTMLFormElement) => form.requestSubmit());
  await dialog.getByRole("button", { name: "Cancel" }).tap();
  expect(await saved()).toEqual(before);
});

test("only changed account orbits submit, preserving creator order and locking pending edits", async ({ page, baseURL }) => {
  const api = await mockServices(page, baseURL);
  const original = {
    orbitId: "1", title: "Field notes", revision: randomUUID(), theme: "ocean",
    profileIds: ["orbit-miareyes", "orbit-sofiarossi"],
  };
  api.shelves.set(viewer.userId, original);
  await login(page, "/orbits/");
  await page.getByRole("button", { name: "Edit Field notes" }).tap();
  const dialog = page.getByRole("dialog");
  const save = dialog.getByRole("button", { name: "Save changes" });
  const form = dialog.locator("form");
  const name = dialog.getByLabel("Orbit name");
  const mia = dialog.getByRole("button", { name: /@miareyes/ });
  await expect(save).toBeDisabled();
  await name.fill(" Field notes ");
  await expect(save).toBeDisabled();
  await form.evaluate((node: HTMLFormElement) => node.requestSubmit());
  await mia.tap();
  await mia.tap();
  await expect(save).toBeEnabled();
  expect(api.writes).toEqual([]);

  let release!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/me/orbits/1", async route => {
    if (route.request().method() === "PUT") await paused;
    await route.fallback();
  });
  try {
    // A second submit can arrive in the same frame as the first.
    await form.evaluate((node: HTMLFormElement) => { node.requestSubmit(); node.requestSubmit(); });
    await expect(dialog.getByRole("button", { name: "Saving…" })).toBeDisabled();
    for (const control of [name, mia, dialog.getByRole("searchbox"),
      dialog.getByRole("button", { name: "ember" }),
      dialog.getByRole("button", { name: "Remove Sofia Rossi" }),
      dialog.getByRole("button", { name: "Remove orbit" }),
      dialog.getByRole("button", { name: "Cancel" })]) {
      await expect(control).toBeDisabled();
    }
    await form.evaluate((node: HTMLFormElement) => node.requestSubmit());
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
  } finally {
    release();
  }
  await expect(dialog).not.toBeVisible();
  expect(api.writes).toEqual([{
    title: original.title, revision: original.revision, theme: "ocean", profileIds: [...original.profileIds].reverse(),
  }]);
});

test("the incoming creator is an immediate change only when absent from the saved orbit", async ({ page, baseURL }) => {
  const api = await mockServices(page, baseURL);
  api.shelves.set(viewer.userId, {
    orbitId: "1", title: "Travel", revision: randomUUID(), theme: "ocean", profileIds: [aria.profileId],
  });
  await login(page, "/orbits/?add=riokim");
  await page.getByRole("button", { name: "Add to Travel" }).tap();
  const dialog = page.getByRole("dialog");
  const save = dialog.getByRole("button", { name: "Save changes" });
  await save.tap();
  await expect(page).toHaveURL("/orbits/");
  expect(api.writes).toMatchObject([{ profileIds: [aria.profileId, rio.profileId] }]);
  await page.goto("/orbits/?add=riokim");
  await page.getByRole("button", { name: "Edit Travel" }).tap();
  await expect(save).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Remove Rio Kim" })).toHaveCount(1);
});

test("unavailable creators must be removed explicitly before saving", async ({ page, baseURL }) => {
  const api = await mockServices(page, baseURL);
  api.shelves.set(viewer.userId, {
    orbitId: "1", title: "Travel", revision: randomUUID(), theme: "ocean", profileIds: ["p_gone", aria.profileId],
  });
  await login(page, "/orbits/");
  await page.getByRole("button", { name: "Edit Travel" }).tap();
  const dialog = page.getByRole("dialog");
  const save = dialog.getByRole("button", { name: "Save changes" });
  await expect(dialog.getByText(/Remove unavailable creators/)).toBeVisible();
  await expect(save).toBeDisabled();
  await dialog.getByRole("button", { name: "lunar" }).tap();
  await expect(save).toBeDisabled();
  await dialog.getByRole("button", { name: "Remove unavailable creator" }).tap();
  await save.tap();
  await expect(dialog).not.toBeVisible();
  expect(api.writes).toMatchObject([{ profileIds: [aria.profileId], theme: "lunar" }]);
});

test("a full orbit keeps the incoming creator available for an explicit swap", async ({ page, baseURL }) => {
  const api = await mockServices(page, baseURL);
  const profiles = ["miareyes", "mileswest", "sofiarossi", "renaoki", "lucahill", "niajames", "kaiellis"];
  const profileIds = profiles.map(handle => "orbit-" + handle);
  api.shelves.set(viewer.userId, {
    orbitId: "1", title: "Travel", revision: randomUUID(), theme: "ocean", profileIds: [...profileIds, aria.profileId],
  });
  await login(page, "/orbits/?add=riokim");
  await page.getByRole("button", { name: "Edit Travel" }).tap();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Remove a creator to add @riokim.")).toBeVisible();
  const incoming = dialog.getByRole("button", { name: /@riokim/ });
  await expect(incoming).toBeDisabled();
  const position = await incoming.boundingBox();
  await dialog.getByRole("button", { name: "Remove Aria Kim" }).tap();
  await expect(incoming).toBeEnabled();
  expect(await incoming.boundingBox()).toEqual(position);
  await incoming.tap();
  await dialog.getByRole("button", { name: "Save changes" }).tap();
  await expect(page).toHaveURL("/orbits/");
  expect(api.writes).toMatchObject([{ profileIds: [...profileIds, rio.profileId] }]);
});

test("guest edits persist, only selected Originals play, and deletion removes the private feed", async ({ page, baseURL }) => {
  const api = await mockServices(page, baseURL);
  await createGuestOrbit(page);
  await page.reload();
  await page.getByRole("button", { name: "Edit Weekend prints" }).tap();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "ocean" })).toHaveAttribute("aria-pressed", "true");
  await dialog.getByLabel("Orbit name").fill("After midnight");
  await dialog.getByRole("button", { name: "Remove Mia Reyes" }).tap();
  await dialog.getByRole("searchbox", { name: "Find creators" }).fill("@renaoki");
  await dialog.getByRole("button", { name: /@renaoki/ }).tap();
  await page.setViewportSize({ width: 667, height: 305 });
  await expect(dialog.getByLabel("Orbit name")).toHaveValue("After midnight");
  const save = dialog.getByRole("button", { name: "Save changes" });
  await expect(save).toBeInViewport({ ratio: 1 });
  await save.tap();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("link", { name: "Open After midnight" }).tap();
  await expect(page).toHaveURL("/?orbit=1");
  const ren = page.getByRole("article", { name: "Post by Ren Aoki" });
  await expect(ren).toBeInViewport({ ratio: 0.95 });
  await expect(ren).toContainText("The city gets louder");
  const share = ren.getByRole("button", { name: "Share post" });
  await expect(share).toBeInViewport({ ratio: 1 });
  const actions = await share.boundingBox();
  const nav = await page.getByRole("navigation", { name: "Mobile" }).boundingBox();
  expect(actions!.y + actions!.height).toBeLessThanOrEqual(nav!.y);
  await page.keyboard.press("ArrowDown");
  await expect(ren).toContainText("A midnight drive");
  await expect(ren).toBeInViewport({ ratio: 0.95 });
  await expect(page.getByLabel("Post position")).toHaveAttribute("max", "2");
  await expect(page.getByLabel("Post position")).toHaveAttribute("value", "2");
  await expect(page.getByRole("navigation", { name: "Mobile" }).getByRole("link", { name: "Orbits" }))
    .toHaveAttribute("aria-current", "page");
  await page.getByRole("navigation", { name: "Current orbit" }).getByRole("link").tap();
  await page.getByRole("button", { name: "Edit After midnight" }).tap();
  await dialog.getByRole("button", { name: "Remove orbit" }).tap();
  await dialog.getByRole("button", { name: "Delete orbit" }).tap();
  await expect(page.getByRole("button", { name: "Choose creators" })).toBeVisible();
  await page.goto("/?orbit=1");
  await expect(page.getByRole("heading", { name: "Orbit unavailable" })).toBeVisible();
  expect(api.reads).toEqual([]);
  expect(api.writes).toEqual([]);
});

test("device import requires consent, keeps the original and isolates private copies after sign-out", async ({ page, baseURL }) => {
  const api = await mockServices(page, baseURL);
  await createGuestOrbit(page);
  await login(page, "/orbits/");
  const choose = page.getByRole("button", { name: "Import a guest orbit from this device" });
  const dialog = page.getByRole("dialog");
  const guestCopy = page.getByRole("link", { name: "Open Weekend prints" });
  await expect(choose).toBeVisible();
  await expect(guestCopy).toHaveCount(0);
  await choose.tap();
  await dialog.getByRole("button", { name: "Weekend prints" }).tap();
  await expect(dialog.getByLabel("Orbit name")).toHaveValue("Weekend prints");
  await dialog.getByRole("button", { name: "Cancel" }).tap();
  expect(api.writes).toEqual([]);

  await choose.tap();
  await dialog.getByRole("button", { name: "Weekend prints" }).tap();
  await dialog.getByLabel("Orbit name").fill("Private selections");
  await dialog.getByRole("searchbox").fill("aria");
  await dialog.getByRole("button", { name: /@aria/ }).tap();
  await dialog.getByRole("button", { name: "Create orbit" }).tap();
  const privateCopy = page.getByRole("link", { name: "Open Private selections" });
  await privateCopy.tap();
  expect(api.writes).toEqual([{
    title: "Private selections", theme: "ocean", profileIds: ["orbit-miareyes", "p_aria"],
  }]);
  await expect(page.getByRole("article", { name: "Post by Aria Kim" })).toContainText("Followers only");
  expect(api.feeds).toEqual(["1"]);

  await page.getByRole("navigation", { name: "Mobile" }).getByRole("button", { name: "More" }).tap();
  await dialog.getByRole("button", { name: "Sign out" }).tap();
  await expect(page).toHaveURL("/");
  await page.getByRole("navigation", { name: "Mobile" }).getByRole("link", { name: "Orbits" }).tap();
  await expect(guestCopy).toBeVisible();
  await expect(privateCopy).toHaveCount(0);
  api.account = { ...viewer, userId: "u_second", profileId: "p_second", username: "second" };
  await login(page, "/orbits/");
  await expect(choose).toBeVisible();
  await expect(privateCopy).toHaveCount(0);
  await page.goto("/?orbit=1");
  await expect(page.getByRole("heading", { name: "Orbit unavailable" })).toBeVisible();
  expect(api.reads.at(-1)).toBe("u_second");
  expect(api.writes).toHaveLength(1);
});

test("a stale edit surfaces a conflict and reopening saves against the latest revision", async ({ page, baseURL }) => {
  const api = await mockServices(page, baseURL);
  const original = {
    orbitId: "1", title: "Travel", revision: randomUUID(), theme: "lunar", profileIds: ["orbit-sofiarossi"],
  };
  api.shelves.set(viewer.userId, original);
  await login(page, "/orbits/");
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "Edit Travel" }).tap();
  await dialog.getByLabel("Orbit name").fill("My draft");
  const newer = { ...original, title: "From another device", revision: randomUUID() };
  api.shelves.set(viewer.userId, newer);
  await dialog.getByRole("button", { name: "Save changes" }).tap();
  await expect(dialog.getByRole("alert")).toContainText("changed elsewhere");
  expect(api.shelves.get(viewer.userId)).toEqual(newer);
  await dialog.getByRole("button", { name: "Cancel" }).tap();
  await page.getByRole("button", { name: "Edit From another device" }).tap();
  await dialog.getByLabel("Orbit name").fill("Summer plans");
  await dialog.getByRole("button", { name: "Save changes" }).tap();
  await expect(page.getByRole("link", { name: "Open Summer plans" })).toBeVisible();
  expect(api.writes).toMatchObject([{ revision: original.revision }, { revision: newer.revision }]);
});
