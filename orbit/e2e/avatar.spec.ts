import { expect, test, type BrowserContext, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

async function editor(page: Page, context: BrowserContext, baseURL: string) {
  const origin = new URL(baseURL).origin;
  const state = {
    image: "original", owner: viewer.profileId, status: "READY", completion: 202,
    reservations: 0, uploads: 0, completions: [] as string[], checks: 0, profileReads: 0,
  };
  await context.route("**/*", route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === origin) return route.continue();
    const send = (json: unknown, status = 200) => route.fulfill({ headers: cors, json, status });
    if (req.method() === "OPTIONS") return send({});
    if (["securetoken.googleapis.com", "identitytoolkit.googleapis.com"].includes(url.hostname)) {
      return mockIdentity(route);
    }
    if (url.hostname === "storage.example.test" && req.method() === "POST") {
      state.uploads++;
      return send({});
    }
    const path = url.pathname;
    if (path === "/me") return send({ status: "ready", user: viewer });
    if (path === "/me/memberships") return send({ enabled: false, memberships: [], creatorStatus: "disabled" });
    if (["/feed", "/discover", "/profiles/tester/posts"].includes(path)) return send({ posts: [] });
    if (path === "/profiles/tester") {
      state.profileReads++;
      const photo = state.image === "original" ? 1 : state.image === "other" ? 2 : 3;
      return send({ profile: {
        ...viewer, profileId: state.owner, bio: "", counts: { posts: 0, likes: "0" },
        image: { imageId: state.image, url: `/editorial/avatar-${photo}.webp`, width: 144, height: 144 },
      } });
    }
    if (path === "/me/profile-picture") {
      return send({
        profilePicture: { imageId: "pic-" + ++state.reservations, profileId: viewer.profileId },
        upload: { url: "https://storage.example.test/fixture", fields: {} },
      });
    }
    if (path === "/me/profile-picture/complete") {
      const { imageId } = req.postDataJSON();
      state.completions.push(imageId);
      if (!state.completion) return route.abort("connectionreset");
      if (state.completion !== 202) return send({}, state.completion);
      return send({ profilePicture: { imageId, profileId: viewer.profileId, status: "PROCESSING" } }, 202);
    }
    if (path.startsWith("/me/profile-picture/pic-")) {
      state.checks++;
      if (state.status === "MISSING") return send({}, 404);
      return send({ profilePicture: {
        imageId: path.split("/").at(-1), profileId: viewer.profileId, status: state.status,
      } });
    }
    return route.fallback();
  });
  await login(page);
  const open = page.getByRole("button", { name: "Edit profile picture" });
  const avatar = open.locator("img");
  await expect(avatar).toHaveAttribute("src", /avatar-1.webp/);
  await open.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Profile picture", { exact: true }).setInputFiles("orbit/apps/web/public/editorial/avatar-3.webp");
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  return { state, dialog, avatar, button };
}

test("a conflicting photo is visible before the creator chooses to keep it", async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 620 });
  const { state, button, dialog, avatar } = await editor(page, context, baseURL!);
  state.status = "FAILED";
  state.image = "other";
  await button("Save").click();
  await expect(dialog.getByRole("alert")).toHaveText(/^Your profile picture changed/);
  await expect(dialog.locator("figure img").first()).toHaveAttribute("src", /avatar-2.webp/);
  await expect(dialog.locator("figure img").last()).toHaveAttribute("src", /^blob:/);
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
  await button("Keep current photo").click();
  await expect(avatar).toHaveAttribute("src", /avatar-2.webp/);
  expect(state.profileReads).toBe(2);
  expect(state.completions).toEqual(["pic-1"]);
});

test("a removed status only offers replacement after the profile actually changes", async ({ page, context, baseURL }) => {
  const { state, button, dialog, avatar } = await editor(page, context, baseURL!);
  state.status = "MISSING";
  state.image = "other";
  await button("Save").click();
  await expect(button("Replace current photo")).toBeEnabled();
  state.status = "READY";
  state.image = "pic-2";
  await button("Replace current photo").click();
  await expect(dialog).toBeHidden();
  await expect(avatar).toHaveAttribute("src", /avatar-3.webp/);
  expect(state.completions).toEqual(["pic-1", "pic-2"]);
});

test("an unchanged photo after failure is not described as a competing upload", async ({ page, context, baseURL }) => {
  const { state, button, dialog } = await editor(page, context, baseURL!);
  state.status = "FAILED";
  await button("Save").click();
  await expect(dialog.getByRole("alert")).toHaveText(/couldn’t be processed/);
  await expect(button("Upload again")).toBeEnabled();
  await expect(button("Replace current photo")).toHaveCount(0);
  expect(state.profileReads).toBe(2);
  expect(state.reservations).toBe(1);
});

test("queue retry reuses one reservation and skips the write when a worker has already finished", async ({ page, context, baseURL }) => {
  const { state, button, dialog, avatar } = await editor(page, context, baseURL!);
  state.completion = 503;
  state.status = "UPLOADING";
  await button("Save").click();
  await expect(button("Retry processing")).toBeEnabled();
  expect(state.completions).toEqual(["pic-1"]);
  state.completion = 429;
  await button("Retry processing").click();
  await expect.poll(() => state.completions.length).toBe(2);
  await expect(button("Retry processing")).toBeEnabled();
  await expect(dialog.getByRole("alert")).toHaveText(/Wait 10 seconds/);
  state.status = "READY";
  state.image = "pic-1";
  await button("Retry processing").click();
  await expect(dialog).toBeHidden();
  await expect(avatar).toHaveAttribute("src", /avatar-3.webp/);
  expect(state.completions).toEqual(["pic-1", "pic-1"]);
  expect(state.uploads).toBe(1);
  expect(state.reservations).toBe(1);
});

test("an interrupted completion can stop and resume status checks without another write", async ({ page, context, baseURL }) => {
  const { state, button, dialog, avatar } = await editor(page, context, baseURL!);
  state.completion = 0;
  state.status = "PROCESSING";
  await button("Save").click();
  await expect.poll(() => state.checks).toBeGreaterThan(0);
  await button("Stop waiting").click();
  await expect(button("Check status")).toBeEnabled();
  state.status = "READY";
  state.image = "pic-1";
  state.owner = "unrelated";
  await button("Check status").click();
  await expect(dialog.getByRole("alert")).toHaveText(/Couldn’t confirm/);
  state.owner = viewer.profileId;
  await button("Check status").click();
  await expect(dialog).toBeHidden();
  await expect(avatar).toHaveAttribute("src", /avatar-3.webp/);
  expect(state.completions).toEqual(["pic-1"]);
  expect(state.uploads).toBe(1);
});

test("an ambiguous completion and a lagging profile require confirmation of the actual photo", async ({ page, context, baseURL }) => {
  const { state, button, dialog, avatar } = await editor(page, context, baseURL!);
  state.completion = 404;
  await button("Save").click();
  await expect(dialog.getByRole("alert")).toHaveText(/Check again to confirm/);
  state.image = "pic-1";
  await button("Check status").click();
  await expect(dialog).toBeHidden();
  await expect(avatar).toHaveAttribute("src", /avatar-3.webp/);
  expect(state.completions).toEqual(["pic-1"]);
  expect(state.uploads).toBe(1);
});

test("an open editor limits automatic reads for a slow worker", async ({ page, context, baseURL }) => {
  await page.clock.install();
  const { state, button, dialog } = await editor(page, context, baseURL!);
  state.status = "PROCESSING";
  await button("Save").click();
  await expect.poll(async () => {
    await page.clock.fastForward(1_000);
    return dialog.getByRole("alert").isVisible();
  }, { intervals: [100] }).toBeTruthy();
  await expect(dialog.getByRole("alert")).toHaveText(/still processing/);
  await expect(button("Check status")).toBeEnabled();
  await page.clock.fastForward(60_000);
  expect(state.checks).toBe(8);
  expect(state.completions).toEqual(["pic-1"]);
});

test("signing out in a second tab cancels photo reconciliation", async ({ page, context, baseURL }) => {
  const { state, button } = await editor(page, context, baseURL!);
  state.status = "FAILED";
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/profiles/tester", async route => {
    if (route.request().method() === "GET") await delayed;
    await route.fallback();
  });
  const profile = page.waitForRequest(req => req.url().endsWith("/profiles/tester") && req.method() === "GET");
  let aborted = false;
  page.on("requestfailed", req => {
    if (req.url().endsWith("/profiles/tester")) aborted = true;
  });
  await button("Save").click();
  await profile;
  try {
    const second = await context.newPage();
    await second.goto("/");
    await expect(second.getByRole("link", { name: "@tester" })).toBeVisible();
    await second.getByRole("button", { name: "More", exact: true }).click();
    await second.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("link", { name: "Create account" }).first()).toBeVisible();
    await expect.poll(() => aborted).toBeTruthy();
  } finally {
    release();
  }
  expect(state.completions).toEqual(["pic-1"]);
});
