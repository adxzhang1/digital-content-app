import { readFile } from "node:fs/promises";
import axe from "axe-core";
import { expect, test, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

test.use({ viewport: { width: 402, height: 754 }, isMobile: true, hasTouch: true });

const bio = "A camera, a 35mm lens and a soft spot for the last bus home.";

async function studio(page: Page, baseURL: string) {
  const origin = new URL(baseURL).origin;
  const state = {
    patches: [] as { displayName: string; bio: string }[],
    hold: Promise.resolve(), failure: false, profileReads: 0,
  };
  await page.route("**/*", async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === origin) return route.continue();
    const send = (json: unknown, status = 200) => route.fulfill({ json, headers: cors, status });
    if (req.method() === "OPTIONS") return send({});
    if (["securetoken.googleapis.com", "identitytoolkit.googleapis.com"].includes(url.hostname)) {
      return mockIdentity(route);
    }
    const path = url.pathname;
    if (path === "/me") return send({ status: "ready", user: viewer });
    if (path === "/me/activity") return send({ events: [] });
    if (path === "/profiles/tester/posts") return send({ posts: [] });
    const profile = {
      ...viewer, bio, counts: { posts: 0, likes: "0" },
      image: { imageId: "original", url: "/editorial/avatar-1.webp", width: 144, height: 144 },
    };
    if (path === "/profiles/tester") {
      state.profileReads++;
      return send({ profile });
    }
    if (path === "/me/profile" && req.method() === "PATCH") {
      const changes = req.postDataJSON();
      state.patches.push(changes);
      await state.hold;
      return state.failure ? send({ message: "Try again shortly." }, 503) :
        send({ profile: { ...profile, ...changes } });
    }
    return route.fallback();
  });
  await login(page, "/activity/");
  await page.getByRole("button", { name: "More", exact: true }).tap();
  await page.getByRole("link", { name: "Creator Studio", exact: true }).tap();
  await expect(page).toHaveURL("/me/");
  const edit = page.getByRole("button", { name: "Edit profile", exact: true });
  await expect(edit).toBeVisible();
  const dialog = page.getByRole("dialog");
  const name = dialog.getByRole("textbox", { name: /Display name/ });
  const about = dialog.getByRole("textbox", { name: /Bio/ });
  const save = dialog.getByRole("button", { name: "Save", exact: true });
  const submit = (count = 1) => dialog.locator("form").evaluate((element, times) => {
    for (let i = 0; i < times; i++) (element as HTMLFormElement).requestSubmit();
  }, count);
  return { state, edit, dialog, name, about, save, submit };
}

async function declineBack(page: Page, message: RegExp) {
  const prompt = page.waitForEvent("dialog");
  await page.evaluate(() => history.back());
  const warning = await prompt;
  await warning.dismiss();
  expect(warning.message()).toMatch(message);
  await expect(page).toHaveURL("/me/");
}

test("unchanged, trimmed or blank profile fields cannot submit or trap Back", async ({ page, baseURL }) => {
  const { state, edit, name, about, save, submit } = await studio(page, baseURL!);
  await edit.tap();
  await expect(save).toBeDisabled();
  await name.fill("  " + viewer.displayName + "  ");
  await about.fill("\n " + bio + " \n");
  await expect(save).toBeDisabled();
  await submit();
  await name.fill("   ");
  await expect(save).toBeDisabled();
  await submit();
  await name.fill(viewer.displayName);
  await page.goBack();
  await expect(page).toHaveURL("/activity/");
  expect(state.patches).toEqual([]);
});

test("profile edits survive canceled Back and send one normalized update while busy", async ({ page, baseURL }) => {
  const { state, edit, dialog, name, about, save, submit } = await studio(page, baseURL!);
  await edit.tap();
  await name.fill("  Juniper Lee ");
  await about.fill("  New work\nfrom home.  ");
  await declineBack(page, /Discard your unsaved changes/);
  await expect(about).toHaveValue("  New work\nfrom home.  ");
  let release!: () => void;
  state.hold = new Promise<void>(resolve => { release = resolve; });
  try {
    await submit(2);
    await expect(name).toBeDisabled();
    await expect(about).toBeDisabled();
    await expect(dialog.getByRole("button", { name: /Saving/ })).toBeDisabled();
    await dialog.getByRole("button", { name: "Close edit profile" }).tap();
    await expect(dialog).toBeVisible();
    await declineBack(page, /saving your profile/);
    await submit();
  } finally {
    release();
  }
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: "Juniper Lee" })).toBeVisible();
  expect(state.patches).toEqual([{ displayName: "Juniper Lee", bio: "New work\nfrom home." }]);
  await edit.tap();
  await expect(save).toBeDisabled();
});

test("a failed edit stays recoverable and clearing the bio is a valid change", async ({ page, baseURL }) => {
  const { state, edit, dialog, about, save } = await studio(page, baseURL!);
  await edit.tap();
  await about.fill(" ");
  state.failure = true;
  await save.tap();
  await expect(dialog.getByRole("alert")).toHaveText("Try again shortly.");
  await expect(save).toBeEnabled();
  state.failure = false;
  await save.tap();
  await expect(dialog).toBeHidden();
  expect(state.patches).toHaveLength(2);
  expect(state.patches[1]).toEqual({ displayName: viewer.displayName, bio: "" });
});

test("the native photo picker previews the current and selected photo without uploading on selection", async ({ page, baseURL }) => {
  const { dialog, state, save } = await studio(page, baseURL!);
  await page.getByRole("button", { name: "Edit profile picture" }).tap();
  const picker = dialog.getByLabel("Profile picture", { exact: true });
  const preview = dialog.getByRole("img", { name: "Selected profile picture" });
  await expect(dialog.getByRole("img", { name: "Current profile picture" })).toHaveAttribute("src", /avatar-1.webp/);
  await expect(save).toBeDisabled();
  await expect(picker).toHaveAccessibleDescription(/Choose photo.*JPEG, PNG or WebP.*Up to 10 MB/);
  expect((await picker.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(dialog.getByText(/location data/)).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect(picker).toBeFocused();
  const choosing = page.waitForEvent("filechooser");
  await picker.tap();
  const chooser = await choosing;
  expect(chooser.isMultiple()).toBe(false);
  await chooser.setFiles("orbit/apps/web/public/editorial/avatar-3.webp");
  await expect(preview).toHaveAttribute("src", /^blob:/);
  await expect(dialog.getByText("avatar-3.webp")).toBeVisible();
  await expect(dialog.getByText(/location data/)).toBeVisible();
  await expect(save).toBeEnabled();
  await declineBack(page, /Discard your unsaved changes/);
  await expect(preview).toBeVisible();
  expect(state.profileReads).toBe(1);
  await page.addScriptTag({ content: axe.source });
  const violations = await page.evaluate(async () => {
    const engine = (window as Window & { axe?: typeof axe }).axe;
    if (!engine) throw new Error("Accessibility checker unavailable.");
    const { violations } = await engine.run("dialog[open]", {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    });
    return violations.map(rule => rule.id);
  });
  expect(violations).toEqual([]);
});

test("photo validation, long names and rotation keep the picker usable", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 600 });
  const { dialog, state, save } = await studio(page, baseURL!);
  await page.getByRole("button", { name: "Edit profile picture" }).tap();
  const picker = dialog.getByLabel("Profile picture", { exact: true });
  await picker.setInputFiles({ name: "empty.png", mimeType: "image/png", buffer: Buffer.alloc(0) });
  await expect(dialog.getByRole("alert")).toContainText("non-empty JPEG, PNG or WebP");
  await expect(save).toBeDisabled();
  await expect(dialog.getByRole("img", { name: "Current profile picture" })).toBeVisible();
  const name = "a-very-long-image-name".repeat(8) + ".webp";
  await picker.setInputFiles({ name, mimeType: "image/webp",
    buffer: await readFile("orbit/apps/web/public/editorial/avatar-1.webp") });
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog.getByText(name)).toBeVisible();
  await expect(save).toBeInViewport({ ratio: 1 });
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(picker).toBeInViewport({ ratio: 1 });
  await expect(save).toBeInViewport({ ratio: 1 });
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect(state.profileReads).toBe(1);
});
