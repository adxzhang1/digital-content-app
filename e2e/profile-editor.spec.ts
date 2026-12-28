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
