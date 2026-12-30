import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "./local-test";
import axe from "axe-core";
import { cors, login, mockIdentity, viewer } from "./mock-identity";
import type { Insights } from "../apps/web/src/features/create-post/insights";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

async function services(page: Page, baseURL?: string) {
  if (!baseURL) throw new Error("Set the Playwright baseURL to a local web server.");
  const origin = new URL(baseURL).origin;
  const state = {
    verified: true,
    sent: 0,
    refreshed: 0,
    uploaded: 0,
    failUpload: false,
    failSubmit: false,
    rejectSubmit: false,
    queueError: "" as "" | "QUEUE_UNAVAILABLE" | "QUEUE_RETRY_LATER",
    alreadySubmitted: false,
    failLibrary: false,
    submissions: [] as string[],
    edits: [] as { caption?: string; publicPreview?: string }[],
    deleted: false,
    deleteAttempts: 0,
    partialDelete: false,
    permanent: false,
    visibility: "",
    caption: "",
    publicPreview: "",
    paymentsReady: false,
    insights: { asOf: "2026-11-30T18:00:00Z", partial: false, posts: [] } as Insights,
  };
  const postId = "post_test";
  const media = [
    { mediaId: "cover", position: 0, type: "IMAGE", url: "/editorial/02.webp" },
    { mediaId: "detail", position: 1, type: "IMAGE", url: "/editorial/03.webp" },
  ];
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const send = (json: unknown, status = 200) => route.fulfill({ json, status, headers: cors });
    if (url.origin === origin && url.pathname === "/__mock_upload") {
      state.uploaded++;
      if (state.failUpload) return route.abort();
      return send({});
    }
    if (url.origin === origin) return route.continue();
    if (request.method() === "OPTIONS") return send({});
    if (url.hostname === "identitytoolkit.googleapis.com") {
      if (url.pathname.endsWith("accounts:sendOobCode")) state.sent++;
      if (!state.verified && url.pathname.endsWith("accounts:lookup")) {
        return send({ users: [{ localId: "test-viewer", email: viewer.email, emailVerified: false }] });
      }
      return mockIdentity(route);
    }
    if (url.hostname === "securetoken.googleapis.com") {
      state.refreshed++;
      return send({ access_token: "verified-token", refresh_token: "refresh-token", expires_in: "3600" });
    }
    const posts = state.visibility && !state.deleted ? [{
      postId,
      profileId: viewer.profileId,
      caption: state.caption,
      publicPreview: state.publicPreview || undefined,
      visibility: state.visibility,
      createdAt: "2026-07-12T18:00:00Z",
      status: "READY",
      likeCount: 42,
      commentCount: 6,
      thumbnail: media[0],
      mediaCount: media.length,
    }] : [];
    switch (url.pathname) {
      case "/me":
        return send({ status: "ready", user: viewer });
      case "/me/activity":
        return send({ events: [] });
      case "/me/memberships":
        return send({ enabled: state.paymentsReady, creatorStatus: state.paymentsReady ? "ready" : "disabled", memberships: [] });
      case "/me/insights":
        return send(state.insights);
      case "/profiles/tester":
        return send({ profile: { ...viewer, bio: "", counts: { posts: posts.length, likes: posts.length ? "42" : "0" } } });
      case "/profiles/tester/posts":
        return state.failLibrary ? send({}, 503) : send({ posts });
      case "/posts/upload":
        return send({
          postId,
          media: request.postDataJSON().media.map(({ contentType }: { contentType: string }, position: number) => ({
            position, contentType, type: "IMAGE", mediaId: String(position), originalKey: String(position),
            upload: { url: origin + "/__mock_upload", fields: { "fake-signature": "test-upload-grant" } },
          })),
        });
      case "/posts":
        state.submissions.push(request.postData() ?? "");
        if (state.rejectSubmit) return send({ message: "Please edit your caption." }, 422);
        if (state.queueError) return send({ code: state.queueError }, state.queueError === "QUEUE_UNAVAILABLE" ? 503 : 429);
        if (state.failSubmit) return send({}, 503);
        state.visibility = request.postDataJSON().visibility;
        state.caption = request.postDataJSON().caption;
        state.publicPreview = request.postDataJSON().publicPreview ?? "";
        if (state.alreadySubmitted) return send({
          code: "INVALID_RESERVATION", message: "Upload details changed, expired or have already been submitted.",
        }, 409);
        return send({ post: { postId, status: "PROCESSING" } }, 201);
      case "/posts/post_test":
        return send({ post: { postId, status: state.visibility ? "READY" : "UPLOADING" } });
      case "/profiles/tester/posts/post_test":
        if (request.method() === "GET") {
          if (!posts.length) return send({}, 404);
          return send({ post: { ...posts[0], media, liked: false } });
        }
        if (request.method() === "DELETE") {
          state.deleteAttempts++;
          state.deleted = true;
          state.permanent = url.searchParams.get("deleteMode") === "force";
          if (state.partialDelete && state.permanent) {
            return send({ code: "MEDIA_DELETE_INCOMPLETE", postId, deleteMode: "force", message: "Retry deletion." }, 503);
          }
          return send({ postId, deleteMode: state.permanent ? "force" : "soft" });
        }
        if (request.method() === "PATCH") {
          const edit = request.postDataJSON();
          state.edits.push(edit);
          if ("caption" in edit) state.caption = edit.caption;
          if ("publicPreview" in edit) state.publicPreview = edit.publicPreview;
        }
        return send({ post: { postId, caption: state.caption, publicPreview: state.publicPreview || undefined } });
      default:
        return route.abort();
    }
  });
  return state;
}

test("Studio drafts survive refresh and publish with the selected audience", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  await login(page);
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "New post" }).click();
  await expect(dialog.getByRole("button", { name: "Members", exact: true })).toBeDisabled();
  await dialog.getByLabel("Attach media").setInputFiles([
    "orbit/apps/web/public/editorial/01.webp",
    "orbit/apps/web/public/editorial/02.webp",
  ]);
  await dialog.getByRole("button", { name: "Move item 2 earlier" }).click();
  await dialog.getByRole("textbox").fill("A second take");
  await dialog.getByRole("button", { name: "Add public preview" }).click();
  await dialog.getByLabel("Public preview").fill("A line that should not be sent");
  await dialog.getByRole("button", { name: "Public", exact: true }).click();
  await expect(dialog.getByLabel("Public preview")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("A second take")).toBeVisible();
  expect(state.uploaded).toBe(0);
  await page.reload();
  await page.getByRole("button", { name: /Drafts/ }).click();
  await page.getByText("A second take").click();
  await dialog.getByRole("textbox").fill("A third take");
  await dialog.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("A third take")).toBeVisible();
  await expect(page.getByText("A second take")).not.toBeVisible();
  await page.getByText("A third take").click();
  await expect(dialog.getByRole("img").first()).toHaveAttribute("alt", "02.webp");
  await expect(dialog.getByRole("button", { name: "Public" })).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "Publish" }).click();
  await expect(dialog.getByText("Your post is live.", { exact: true })).toBeVisible();
  expect(state.uploaded).toBe(2);
  expect(state.visibility).toBe("PUBLIC");
  expect(JSON.parse(state.submissions[0])).not.toHaveProperty("publicPreview");
  await dialog.getByRole("button", { name: "Back to posts" }).click();
  await expect(page.getByText("A third take")).toBeVisible();
  await page.getByRole("button", { name: /Drafts/ }).click();
  await expect(page.getByText("No drafts yet")).toBeVisible();
});

for (const source of ["Studio", "post viewer"]) {
  test(`an incomplete permanent deletion in ${source} hides the post and allows only an explicit retry`,
    async ({ page, baseURL }) => {
      const state = await services(page, baseURL);
      state.visibility = "FOLLOWERS";
      state.caption = "Hidden archive";
      state.partialDelete = true;
      page.on("dialog", prompt => prompt.accept());
      await login(page, source === "Studio" ? "/me/" : "/profiles/tester/posts/post_test/");
      if (source === "post viewer") {
        await expect(page.getByRole("group", { name: "Photo set" })).toHaveAccessibleDescription("Photo 1 of 2");
      }
      await page.getByRole("button", { name: "Manage post", exact: true }).click();
      if (source === "Studio") {
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("button", { name: "Delete", exact: true }).click();
        await dialog.getByRole("checkbox", { name: /media files/ }).check();
      }
      await page.getByRole("button", { name: "Delete permanently", exact: true }).click();
      await expect(page).toHaveURL("/me/");
      const panel = page.getByRole("region", { name: "Incomplete media deletion" });
      await expect(panel.getByText("post_test")).toBeVisible();
      await expect(page.getByText("Post and media deleted.")).toHaveCount(0);
      await expect(page.getByText("Hidden archive")).toHaveCount(0);
      expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("Hidden archive");
      await page.reload();
      const retry = panel.getByRole("button", { name: "Retry permanent deletion" });
      await expect(retry).toBeVisible();
      expect(state.deleteAttempts).toBe(1);
      await retry.click();
      await expect(panel.getByRole("alert")).toContainText("still unconfirmed");
      state.partialDelete = false;
      await retry.click();
      await expect(panel).toHaveCount(0);
      expect(state.deleteAttempts).toBe(3);
      expect(state.permanent).toBe(true);
      await page.reload();
      await expect(page.getByText("Share your first post")).toBeVisible();
      await expect(panel).toHaveCount(0);
    });
}

test("a generic deletion outage keeps the post visible until a manual retry succeeds", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.visibility = "FOLLOWERS";
  state.caption = "Still visible";
  await page.addInitScript(() => localStorage.setItem("orbit:media-deletions:someone-else", "post_private"));
  let requests = 0;
  await page.route("**/posts/post_test?deleteMode=force", route => {
    if (route.request().method() !== "DELETE") return route.fallback();
    if (++requests === 1) return route.fulfill({ status: 503, headers: cors, json: { message: "Temporary outage." } });
    if (requests === 2) return route.fulfill({ status: 200, headers: cors, json: { postId: "another_post", deleteMode: "force" } });
    return route.fallback();
  });
  await login(page);
  await page.getByRole("button", { name: "Manage post" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await dialog.getByRole("checkbox", { name: /media files/ }).check();
  await dialog.getByRole("button", { name: "Delete permanently" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Temporary outage.");
  await dialog.getByRole("button", { name: "Close delete post?" }).click();
  await expect(page.getByText("Still visible")).toBeVisible();
  await expect(page.getByRole("region", { name: "Incomplete media deletion" })).toHaveCount(0);
  await expect(page.getByText("post_private")).toHaveCount(0);
  const panel = page.getByRole("region", { name: "Unconfirmed permanent deletion" });
  await expect(panel.getByText("post_test")).toBeVisible();
  expect(state.deleted).toBe(false);
  const retry = panel.getByRole("button", { name: "Retry permanent deletion" });
  page.once("dialog", prompt => prompt.dismiss());
  await retry.click();
  expect(requests).toBe(1);
  page.once("dialog", prompt => prompt.accept());
  await retry.click();
  await expect(panel.getByRole("alert")).toContainText("still unconfirmed");
  await expect(page.getByText("Still visible")).toBeVisible();
  state.failLibrary = true;
  const refresh = page.waitForResponse(response => response.url().endsWith("/profiles/tester/posts") && response.status() === 503);
  page.once("dialog", prompt => prompt.accept());
  await retry.click();
  await refresh;
  await expect(panel).toHaveCount(0);
  await expect(page.getByText("Still visible")).toHaveCount(0);
  expect(requests).toBe(3);
  expect(state.deleted).toBe(true);
  expect(await page.evaluate(() => localStorage.getItem("orbit:media-deletions:someone-else"))).toBe("post_private");
});

test("an interrupted deletion persists only the reference, keeps 404 unconfirmed and can be dismissed", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.visibility = "FOLLOWERS";
  state.caption = "Private archive";
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/posts/post_test?deleteMode=force", async route => {
    if (route.request().method() !== "DELETE") return route.fallback();
    if (++state.deleteAttempts === 1) {
      state.deleted = true;
      await hold;
      return route.abort();
    }
    return route.fulfill({ status: 404, headers: cors, json: { code: "POST_NOT_FOUND", message: "Post not found." } });
  });
  await login(page);
  const key = "orbit:media-deletions:" + viewer.profileId;
  const stored = () => page.evaluate(name => localStorage.getItem(name), key);
  await page.getByRole("button", { name: "Manage post" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await dialog.getByRole("checkbox", { name: /media files/ }).check();
  expect(await stored()).toBeNull();
  let cancelDismissal = false;
  page.on("dialog", prompt => cancelDismissal ? prompt.dismiss() : prompt.accept());
  try {
    await dialog.getByRole("button", { name: "Delete permanently" }).click();
    await expect.poll(() => state.deleteAttempts).toBe(1);
    expect(await stored()).toBe("?post_test");
    await page.reload();
  } finally {
    release();
  }
  const panel = page.getByRole("region", { name: "Unconfirmed permanent deletion" });
  await expect(panel.getByText("post_test")).toBeVisible();
  await expect(page.getByText("Share your first post")).toBeVisible();
  expect(state.deleteAttempts).toBe(1);
  await panel.getByRole("button", { name: "Retry permanent deletion" }).click();
  await expect(panel.getByRole("alert")).toContainText("doesn’t confirm deletion");
  expect(await stored()).toBe("?post_test");
  const dismiss = panel.getByRole("button", { name: "Dismiss reminder" });
  cancelDismissal = true;
  await dismiss.click();
  await expect(panel).toBeVisible();
  cancelDismissal = false;
  await dismiss.click();
  await expect(panel).toHaveCount(0);
  expect(await stored()).toBeNull();
  await page.reload();
  await expect(page.getByText("Share your first post")).toBeVisible();
  await expect(panel).toHaveCount(0);
  expect(state.deleteAttempts).toBe(2);
});

test("public previews are separate, reviewed, restored and editable without changing the caption", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  await login(page);
  const dialog = page.getByRole("dialog");
  const preview = dialog.getByRole("textbox", { name: "Public preview" });
  await page.getByRole("button", { name: "New post" }).click();
  await dialog.getByLabel("Attach media").setInputFiles("orbit/apps/web/public/editorial/06.webp");
  await dialog.getByRole("textbox").fill("Private studio notes");
  await dialog.getByRole("button", { name: "Add public preview" }).click();
  await expect(preview).toHaveValue("");
  await expect(preview).toHaveAttribute("maxlength", "100");
  await preview.fill("  My working process  ");
  await preview.press("Enter");
  await dialog.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("Private studio notes")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: /Drafts/ }).click();
  await page.getByText("Private studio notes").click();
  await expect(preview).toHaveValue("My working process");
  await dialog.getByRole("button", { name: "Review post" }).click();
  const publicSection = dialog.getByRole("region", { name: "Public preview" });
  await expect(publicSection).toContainText("My working process");
  await expect(publicSection).not.toContainText("Private studio notes");
  await expect(dialog.getByRole("region", { name: "Restricted content" })).toContainText("Private studio notes");
  await dialog.getByRole("button", { name: "Edit post" }).click();
  await preview.fill("  A look inside  ");
  await dialog.getByRole("button", { name: "Review post" }).click();
  await expect(publicSection).toContainText("A look inside");
  expect(state.uploaded).toBe(0);
  await dialog.getByRole("button", { name: "Publish" }).click();
  await expect(dialog.getByText("Your post is live.", { exact: true })).toBeVisible();
  expect(state.visibility).toBe("FOLLOWERS");
  expect(state.publicPreview).toBe("A look inside");
  expect(state.caption).toBe("Private studio notes");
  await dialog.getByRole("button", { name: "Back to posts" }).click();
  const manage = page.getByRole("button", { name: "Manage post" });
  await manage.click();
  await expect(preview).toHaveValue("A look inside");
  await preview.fill("A new preview");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Public preview saved." })).toBeInViewport();
  await page.getByRole("searchbox").fill("A new preview");
  await manage.click();
  await expect(preview).toHaveValue("A new preview");
  await dialog.getByRole("button", { name: "Remove preview" }).click();
  state.failLibrary = true;
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Public preview removed." })).toBeInViewport();
  await expect(page.getByText(/Couldn’t refresh/)).toBeVisible();
  await expect(page.getByText("No matching posts.")).toBeVisible();
  expect(state.edits).toEqual([{ publicPreview: "A new preview" }, { publicPreview: "" }]);
  expect(state.caption).toBe("Private studio notes");
});

test("Manage confirms a successful edit at the current scroll position and retires stale notices", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.visibility = "FOLLOWERS";
  state.caption = "One last waterfall";
  state.publicPreview = "After the rain";
  const otherPosts = Array.from({ length: 24 }, (_, index) => ({
    postId: "post_" + index, profileId: viewer.profileId, caption: "Trip " + index, visibility: "PUBLIC",
    createdAt: "2026-07-13T18:00:00Z", status: "READY", likeCount: 0, commentCount: 0, mediaCount: 1,
  }));
  await page.route("**/profiles/tester/posts", route => route.request().method() === "GET"
    ? route.fulfill({ headers: cors, json: { posts: [...otherPosts, {
      ...otherPosts[0], postId: "post_test", caption: state.caption, publicPreview: state.publicPreview, visibility: state.visibility,
    }] } })
    : route.fallback());
  let tries = 0;
  await page.route("**/profiles/tester/posts/post_test", route => {
    if (route.request().method() !== "PATCH") return route.fallback();
    if (++tries === 1) return route.fulfill({ status: 503, headers: cors, json: { message: "Save failed." } });
    if (tries === 2) return route.fulfill({ headers: cors, json: { post: {
      postId: "post_test", caption: state.caption, publicPreview: state.publicPreview,
    } } });
    return route.fallback();
  });
  await page.clock.install();
  await login(page);
  const manage = page.getByRole("button", { name: "Manage post" }).last();
  const dialog = page.getByRole("dialog");
  const preview = dialog.getByRole("textbox", { name: "Public preview" });
  const save = dialog.getByRole("button", { name: "Save changes" });
  const confirmation = page.getByRole("status").filter({ hasText: "Public preview saved." });
  await manage.evaluate(button => button.scrollIntoView({ block: "center" }));
  const position = await page.evaluate(() => window.scrollY);
  expect(position).toBeGreaterThan(1600);
  await manage.tap();
  await preview.fill("Cold mountain air");
  await save.tap();
  await expect(dialog.getByRole("alert")).toHaveText("Save failed.");
  await expect(page.getByText("Public preview saved.")).toHaveCount(0);
  await save.tap();
  await expect(dialog.getByRole("alert")).toContainText("Couldn’t confirm");
  await expect(page.getByText("Public preview saved.")).toHaveCount(0);
  await expect(preview).toHaveValue("Cold mountain air");
  await save.tap();
  await expect(confirmation).toBeInViewport({ ratio: 1 });
  await expect(confirmation).toHaveAttribute("aria-atomic", "true");
  expect(await confirmation.evaluate(notice => notice.getBoundingClientRect().bottom)).toBeLessThan(844 - 60);
  expect(await page.evaluate(() => window.scrollY)).toBe(position);

  await manage.tap();
  await expect(preview).toHaveValue("Cold mountain air");
  await expect(page.getByText("Public preview saved.")).toHaveCount(0);
  await dialog.getByRole("textbox", { name: /Caption/ }).fill("A second trip");
  await save.tap();
  const captionSaved = page.getByRole("status").filter({ hasText: "Caption saved." });
  await expect(captionSaved).toBeInViewport({ ratio: 1 });
  await page.clock.fastForward(5000);
  await expect(captionSaved).toHaveCount(0);
  await manage.tap();
  await preview.fill("Behind the waterfall");
  await save.tap();
  await expect(confirmation).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: /Drafts/ }).tap();
  await expect(confirmation).toHaveCount(0);
  await page.getByRole("button", { name: "Posts", exact: true }).tap();
  await expect(manage).toBeVisible();
  await expect(confirmation).toHaveCount(0);
});

test("the mobile create button works from Studio and preserves the sign-in destination", async ({ page, baseURL }) => {
  await services(page, baseURL);
  await page.goto("/me/?create=1");
  await expect(page.getByRole("heading", { name: "Creator Studio" })).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "Sign in" }).click();
  await page.getByLabel("Email address").fill(viewer.email);
  await page.getByLabel("Password", { exact: true }).fill("example-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "New post" });
  await expect(editor).toBeVisible();
  await editor.getByRole("button", { name: "Close new post" }).click();
  await expect(page).toHaveURL("/me/");
  await page.getByRole("link", { name: "Create post" }).click();
  await expect(editor).toBeVisible();
});

// Mobile Chrome emulation has no software keyboard. Replay the visible area
// left by Safari's keyboard, including the pan after an input gains focus.
async function keyboard(page: Page, height?: number, offsetTop = 0) {
  await page.evaluate(({ height, offsetTop }) => {
    const viewport = window.visualViewport!;
    for (const [key, value] of Object.entries({ height, offsetTop })) {
      if (height !== undefined) Object.defineProperty(viewport, key, { value, configurable: true });
      else Reflect.deleteProperty(viewport, key);
    }
    viewport.dispatchEvent(new Event("resize"));
    viewport.dispatchEvent(new Event("scroll"));
  }, { height, offsetTop });
}

async function expectTypingSpace(field: Locator) {
  await expect(field).toBeFocused();
  await expect.poll(() => field.evaluate(control => {
    const viewport = window.visualViewport!;
    const dialog = control.closest("dialog")!;
    const rect = dialog.getBoundingClientRect();
    const footer = dialog.querySelector("footer")?.getBoundingClientRect().top ?? rect.bottom;
    const box = control.getBoundingClientRect();
    return box.top >= Math.max(viewport.offsetTop, rect.top) &&
      box.bottom <= Math.min(viewport.offsetTop + viewport.height - 44, rect.bottom, footer) &&
      document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === control;
  })).toBe(true);
}

test("portrait typing keeps the caption and preview above the keyboard without losing the scroll position",
  async ({ page, baseURL }) => {
    const state = await services(page, baseURL);
    await page.setViewportSize({ width: 402, height: 715 });
    await login(page);
    await page.getByRole("button", { name: "New post" }).click();
    const editor = page.getByRole("dialog");
    await editor.getByLabel("Attach media").setInputFiles([
      "orbit/apps/web/public/editorial/01.webp",
      "orbit/apps/web/public/editorial/02.webp",
      "orbit/apps/web/public/editorial/03.webp",
    ]);
    await editor.getByRole("button", { name: "Move item 2 earlier" }).click();
    const caption = editor.getByRole("textbox", { name: /Caption/ });
    await caption.focus();
    await keyboard(page, 355);
    await expectTypingSpace(caption);
    await caption.pressSequentially("Three waterfalls at dusk.");
    await caption.blur();
    await keyboard(page);
    await editor.getByRole("button", { name: "Add public preview" }).click();
    const preview = editor.getByRole("textbox", { name: "Public preview" });
    const scroll = () => editor.evaluate(dialog => dialog.scrollTop);
    await preview.evaluate(input => {
      const dialog = input.closest("dialog")!;
      const footer = dialog.querySelector("footer")!.getBoundingClientRect();
      dialog.scrollTop += input.getBoundingClientRect().bottom - footer.top + 8;
    });
    await preview.tap();
    const initial = await scroll();
    // Some keyboards shrink the layout below its width without rotating
    // the device. Keep the focused input at the same scroll position.
    await page.evaluate(() => {
      const height = Object.getOwnPropertyDescriptor(window, "innerHeight")!;
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 340 });
      window.dispatchEvent(new Event("resize"));
      Object.defineProperty(window, "innerHeight", height);
      window.dispatchEvent(new Event("resize"));
    });
    expect(await scroll()).toBe(initial);
    await keyboard(page, 390, 57);
    await expectTypingSpace(preview);
    await preview.pressSequentially("Waterfalls in three frames.");
    await keyboard(page, 300, 95);
    await expectTypingSpace(preview);
    await keyboard(page, 360, 345);
    await expectTypingSpace(preview);
    await expect(preview).toHaveAccessibleDescription(/Everyone can read/);
    await page.addScriptTag({ content: axe.source });
    const issues = await editor.evaluate(async element => {
      const engine = (window as Window & { axe?: typeof axe }).axe;
      if (!engine) throw new Error("Accessibility checker unavailable.");
      const { violations } = await engine.run(element, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
        resultTypes: ["violations"],
      });
      return violations.flatMap(violation => violation.nodes.map(node => [violation.id, node.target, node.failureSummary]));
    });
    expect(issues).toEqual([]);
    await preview.press("Enter");
    await keyboard(page);
    await expect.poll(scroll).toBe(initial);
    await expect(preview).toHaveValue("Waterfalls in three frames.");
    await expect(caption).toHaveValue("Three waterfalls at dusk.");
    expect(state.uploaded).toBe(0);
    // A creator can scroll back to the pictures while still editing.
    await preview.focus();
    await keyboard(page, 340);
    await expectTypingSpace(preview);
    await editor.evaluate(dialog => { dialog.scrollTop = 110; });
    await preview.blur();
    await keyboard(page);
    await expect.poll(() => editor.locator("form").evaluate(form => getComputedStyle(form).paddingBottom)).toBe("0px");
    expect(await scroll()).toBe(110);
    await editor.getByRole("button", { name: "Save draft" }).tap();
    await expect(page.getByText("Three waterfalls at dusk.")).toBeVisible();
  });

test("portrait typing makes room in short profile and post editors", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.visibility = "FOLLOWERS";
  state.caption = "Last light";
  state.publicPreview = "Behind the lens";
  await login(page);
  const editor = page.getByRole("dialog");
  await page.getByRole("button", { name: "Edit profile", exact: true }).tap();
  const bio = editor.getByRole("textbox", { name: /Bio/ });
  await bio.focus();
  await keyboard(page, 305, 15);
  await expectTypingSpace(bio);
  await bio.blur();
  await keyboard(page);
  await editor.getByRole("button", { name: "Close edit profile" }).tap();
  await page.getByRole("button", { name: "Manage post" }).click();
  const preview = editor.getByRole("textbox", { name: "Public preview" });
  await preview.focus();
  await keyboard(page, 335);
  await expectTypingSpace(preview);
  await preview.press("Enter");
  await keyboard(page);
  await expect(preview).toHaveValue("Behind the lens");
  await expect(editor).toBeVisible();
  expect(state.edits).toEqual([]);
});

test("Studio keeps preview text when a landscape keyboard leaves no space to type", async ({ page, baseURL }) => {
  await services(page, baseURL);
  await login(page);
  await page.getByRole("button", { name: "New post" }).click();
  const editor = page.getByRole("dialog");
  await editor.getByRole("button", { name: "Add public preview" }).click();
  const input = editor.getByRole("textbox", { name: "Public preview" });
  const hint = editor.getByText(/Rotate to portrait for more typing space/);
  await input.fill("The first stroke");
  await page.setViewportSize({ width: 874, height: 292 });
  await input.click();
  // A transient collapse while the keyboard opens must not steal focus.
  await keyboard(page, 0);
  await keyboard(page, 54);
  await expect.poll(() => input.evaluate(field => field.getBoundingClientRect().bottom)).toBeLessThanOrEqual(54);
  await expect(input).toBeFocused();
  await expect(hint).not.toBeVisible();
  await keyboard(page, 24);
  await expect(input).not.toBeFocused();
  await keyboard(page);
  await expect(hint).toBeInViewport({ ratio: 1 });
  await expect(input).toHaveValue("The first stroke");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(hint).not.toBeVisible();
  await input.click();
  await keyboard(page, 320);
  await input.press("End");
  await input.pressSequentially(" today");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("The first stroke today");
  await keyboard(page);
  await editor.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("The first stroke today")).toBeVisible();
});

test("Studio filters, edits and confirms deletion of a published post", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.visibility = "FOLLOWERS";
  state.caption = "Behind the scenes";
  await login(page);
  await page.getByText("Behind the scenes").waitFor();
  await page.getByLabel("Audience", { exact: true }).selectOption("PUBLIC");
  await expect(page.getByText("No matching posts.")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page.getByRole("button", { name: "Manage post", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("Behind the lens");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByText("Behind the lens")).toBeVisible();
  await page.getByRole("button", { name: "Manage post", exact: true }).click();
  await dialog.getByRole("button", { name: "Delete" }).click();
  expect(state.deleted).toBe(false);
  const erase = dialog.getByRole("checkbox", { name: /media files/ });
  await expect(erase).not.toBeChecked();
  await erase.check();
  await dialog.getByRole("button", { name: "Delete permanently", exact: true }).click();
  await expect(page.getByText("Share your first post")).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Post and media deleted." })).toBeInViewport();
  expect(state.deleted).toBe(true);
  expect(state.permanent).toBe(true);
});

test("unverified creators can draft and explicitly request verification before uploading", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.verified = false;
  await login(page);
  const photo = page.getByRole("button", { name: "Edit profile picture" });
  await expect(photo).toBeDisabled();
  await page.getByRole("button", { name: "New post" }).click();
  await page.getByLabel("Attach media").setInputFiles("orbit/apps/web/public/editorial/01.webp");
  await expect(page.getByRole("button", { name: "Publish" })).toBeDisabled();
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("Untitled draft")).toBeVisible();
  expect(state.sent).toBe(0);
  expect(state.uploaded).toBe(0);
  await page.getByRole("button", { name: "Send verification email" }).click();
  await expect(page.getByText(/Open the link we sent/)).toBeVisible();
  expect(state.sent).toBe(1);
  state.verified = true;
  await page.getByRole("button", { name: "Check verification" }).click();
  await expect(photo).toBeEnabled();
  expect(state.refreshed).toBeGreaterThan(0);
});

test("Insights compares publication windows in UTC with lifetime interactions and post links", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  const recent = {
    postId: "post_lead",
    caption: "After sunset",
    mediaType: "IMAGE" as const,
    thumbnailUrl: "/editorial/01.webp",
    visibility: "FOLLOWERS" as const,
    createdAt: "2026-11-24T00:00:00Z",
    likeCount: 42,
    commentCount: 7,
  };
  state.insights.posts = [
    recent,
    { ...recent, postId: "post_mid", caption: "Soundcheck", createdAt: "2026-11-23T23:59:59Z",
      likeCount: 100, commentCount: 35, thumbnailUrl: "/editorial/02.webp", visibility: "MEMBERS" },
    { ...recent, postId: "post_older", caption: "Morning walk", createdAt: "2026-10-31T23:59:59Z",
      likeCount: 420, commentCount: 53, visibility: "PUBLIC" },
  ];
  state.insights.partial = true;
  await login(page);
  await expect(page.getByRole("main").getByRole("link", { name: "Activity" })).toHaveAttribute("href", "/activity/");
  await page.getByRole("button", { name: "Insights" }).click();
  const report = page.getByRole("region", { name: "Post insights" });
  await expect(report.getByRole("definition").first()).toHaveText("184");
  await expect(report.getByText(/Limited to the latest/)).toBeVisible();
  await expect(report.getByRole("link").first()).toHaveAttribute("href", "/profiles/tester/posts/post_mid/");
  await report.getByRole("button", { name: "7 days" }).click();
  await expect(report.getByText("2 posts published")).not.toBeVisible();
  await expect(report.getByText("1 post published")).toBeVisible();
  await expect(report.getByRole("link").first()).toHaveAttribute("href", "/profiles/tester/posts/post_lead/");
  await report.getByRole("button", { name: "90 days" }).click();
  await expect(report.getByRole("definition").first()).toHaveText("657");
  await expect(report.getByRole("link").first()).toHaveAttribute("href", "/profiles/tester/posts/post_older/");
  await expect(report.getByRole("button", { name: /partial/ }).first()).toBeVisible();
  const bar = report.getByRole("button", { name: /Nov 21.*Nov 30/ });
  await bar.click();
  await expect(bar).toHaveAttribute("aria-pressed", "true");
  state.insights.posts = [];
  state.insights.partial = false;
  await report.getByRole("button", { name: "Refresh insights" }).click();
  await expect(report.getByText("No posts in this period")).toBeVisible();
});

test("interrupted uploads keep a recovery draft with caption, files and audience after reload", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.failUpload = true;
  await login(page);
  const editor = page.getByRole("dialog");
  await page.getByRole("button", { name: "New post" }).click();
  await editor.getByLabel("Attach media").setInputFiles("orbit/apps/web/public/editorial/01.webp");
  await editor.getByRole("textbox").fill("Recovered after network loss");
  await editor.getByRole("button", { name: "Publish" }).click();
  await expect(editor.getByRole("alert")).toContainText("Media upload failed");
  await page.reload();
  await page.getByRole("button", { name: /Drafts/ }).click();
  await page.getByText("Recovered after network loss").click();
  await expect(editor.getByRole("img")).toHaveAttribute("alt", "01.webp");
  await expect(editor.getByRole("button", { name: "Followers" })).toHaveAttribute("aria-pressed", "true");
  await editor.getByRole("textbox").fill("Recovered in landscape");
  // Reproduce the offset left by a portrait keyboard after caption entry.
  await editor.evaluate(dialog => { dialog.scrollTop = 120; });
  const close = editor.getByRole("button", { name: "Close edit draft" });
  await expect(close).not.toBeInViewport();
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(editor.getByRole("heading", { name: "Edit draft" })).toBeInViewport({ ratio: 1 });
  await expect(close).toBeInViewport({ ratio: 1 });
  await expect(editor.getByRole("textbox")).toBeInViewport({ ratio: 1 });
  await close.click();
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("Recovered in landscape")).toBeVisible();
});

test("a lost submit response can resume the same reservation without uploading the media twice", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.paymentsReady = true;
  state.failSubmit = true;
  await login(page);
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "New post" }).click();
  await dialog.getByLabel("Attach media").setInputFiles("orbit/apps/web/public/editorial/02.webp");
  await dialog.getByRole("textbox").fill("Once only");
  await dialog.getByRole("button", { name: "Members", exact: true }).click();
  await dialog.getByRole("button", { name: "Add public preview" }).click();
  await dialog.getByLabel("Public preview").fill("Members get a closer look");
  await dialog.getByRole("button", { name: "Review post" }).click();
  await expect(dialog.getByText("Members only")).toBeVisible();
  await dialog.getByRole("button", { name: "Publish" }).click();
  await expect(dialog.getByRole("button", { name: "Finish publishing" })).toBeVisible();
  // A fresh tab cannot rely on sessionStorage to find the reservation.
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await page.getByRole("button", { name: /Drafts/ }).click();
  await page.getByText("Once only").click();
  await expect(dialog.getByRole("button", { name: "Finish publishing" })).toBeVisible();
  // A retry needs the reservation and original text. Reading a potentially
  // large video back into memory to finish publishing would be redundant.
  const reads = await page.evaluateHandle(() => {
    const stores: string[] = [];
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (key) {
      if (this.transaction.db.name === "orbit-studio") stores.push(this.name);
      return get.call(this, key);
    };
    return stores;
  });
  state.failSubmit = false;
  await dialog.getByRole("button", { name: "Finish publishing" }).click();
  await expect(dialog.getByText("Your post is live.", { exact: true })).toBeVisible();
  expect(await reads.jsonValue()).not.toContain("media");
  expect(state.uploaded).toBe(1);
  expect(state.visibility).toBe("MEMBERS");
  expect(state.publicPreview).toBe("Members get a closer look");
  expect(state.submissions).toHaveLength(2);
  expect(state.submissions[0]).toBe(state.submissions[1]);
  expect(state.submissions[0]).not.toContain("test-upload-grant");
});

test("a rejected publication leaves the recovery draft editable after reload", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.rejectSubmit = true;
  await login(page);
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "New post" }).click();
  await dialog.getByLabel("Attach media").setInputFiles("orbit/apps/web/public/editorial/01.webp");
  await dialog.getByRole("textbox").fill("Keep this copy");
  await dialog.getByRole("button", { name: "Publish" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Please edit your caption.");
  await page.reload();
  await page.getByRole("button", { name: /Drafts/ }).click();
  await page.getByText("Keep this copy").click();
  await expect(dialog.getByRole("textbox")).toHaveValue("Keep this copy");
  await expect(dialog.getByRole("img")).toHaveAttribute("alt", "01.webp");
  await expect(dialog.getByRole("button", { name: "Publish" })).toBeEnabled();
  expect(state.uploaded).toBe(1);
  expect(state.submissions).toHaveLength(1);
});

test("creators on shared devices can opt out of recovery before publishing", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.failUpload = true;
  await login(page);
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "New post" }).click();
  await dialog.getByLabel("Attach media").setInputFiles("orbit/apps/web/public/editorial/01.webp");
  await dialog.getByRole("checkbox", { name: /recovery draft/ }).uncheck();
  await dialog.getByRole("button", { name: "Publish" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Media upload failed");
  await dialog.getByRole("button", { name: "Close new post" }).click();
  await dialog.getByRole("button", { name: "Discard changes" }).click();
  await page.reload();
  await page.getByRole("button", { name: /Drafts/ }).click();
  await expect(page.getByText("No drafts yet")).toBeVisible();
});

test("without a saved draft, a dropped submission can be retried only in the current Studio session", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.failSubmit = true;
  await login(page);
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "New post" }).click();
  await dialog.getByLabel("Attach media").setInputFiles("orbit/apps/web/public/editorial/01.webp");
  await dialog.getByRole("textbox").fill("Private retry text");
  await dialog.getByRole("checkbox", { name: /recovery draft/ }).uncheck();
  await dialog.getByRole("button", { name: "Publish" }).click();
  await expect(dialog.getByText(/hasn’t been published/)).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Finish publishing" })).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: /Drafts/ }).click();
  await expect(page.getByText("No drafts yet")).toBeVisible();
  const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  expect(storage).not.toContain("pending-post:");
  expect(storage).not.toContain("Private retry text");
  state.failSubmit = false;
  await page.getByRole("button", { name: "Post status", exact: true }).click();
  await dialog.getByRole("button", { name: "Finish publishing" }).click();
  await expect(dialog.getByText("Your post is live.", { exact: true })).toBeVisible();
  expect(state.uploaded).toBe(1);
  expect(state.submissions).toHaveLength(2);
  expect(state.submissions[0]).toEqual(state.submissions[1]);
  expect(state.caption).toBe("Private retry text");
});

test("a reservation already finalized in another tab is reconciled before allowing a new upload", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.alreadySubmitted = true;
  await login(page);
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "New post" }).click();
  await dialog.getByLabel("Attach media").setInputFiles("orbit/apps/web/public/editorial/01.webp");
  await dialog.getByRole("button", { name: "Publish" }).click();
  await expect(dialog.getByText("Your post is live.", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Back to posts" }).click();
  await page.getByRole("button", { name: /Drafts/ }).click();
  await expect(page.getByText("No drafts yet")).toBeVisible();
  expect(state.uploaded).toBe(1);
  expect(state.submissions).toHaveLength(1);
});

test("a delayed publishing queue preserves the reservation and never resubmits without a click", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.queueError = "QUEUE_RETRY_LATER";
  await page.clock.install();
  await login(page);
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "New post" }).click();
  await dialog.getByLabel("Attach media").setInputFiles("orbit/apps/web/public/editorial/01.webp");
  await dialog.getByRole("textbox").fill("Keep this reservation");
  await dialog.getByRole("button", { name: "Publish", exact: true }).click();
  const finish = dialog.getByRole("button", { name: "Finish publishing" });
  await expect(dialog.getByRole("alert")).toContainText("10 seconds");
  await expect(finish).toBeDisabled();
  await page.reload();
  await page.getByRole("button", { name: "Post status", exact: true }).click();
  await expect(finish).toBeDisabled();
  await page.clock.fastForward(11_000);
  await expect(finish).toBeEnabled();
  expect(state.submissions).toHaveLength(1);
  state.queueError = "QUEUE_UNAVAILABLE";
  await finish.click();
  await expect(dialog.getByRole("alert")).toContainText("Publishing is delayed");
  await expect(finish).toBeDisabled();
  state.queueError = "";
  await page.clock.fastForward(11_000);
  await expect(finish).toBeEnabled();
  expect(state.submissions).toHaveLength(2);
  await finish.click();
  await expect(dialog.getByText("Your post is live.", { exact: true })).toBeVisible();
  expect(state.submissions).toHaveLength(3);
  expect(new Set(state.submissions).size).toBe(1);
  expect(state.uploaded).toBe(1);
  expect(state.caption).toBe("Keep this reservation");
});

test("a confirmed deletion stays removed if the follow-up library request fails", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.visibility = "FOLLOWERS";
  state.caption = "Retired post";
  await login(page);
  await page.getByRole("button", { name: "Manage post" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  state.failLibrary = true;
  const refresh = page.waitForResponse(response => response.url().endsWith("/profiles/tester/posts") && response.status() === 503);
  await dialog.getByRole("button", { name: "Delete post", exact: true }).click();
  await refresh;
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Post removed." })).toBeInViewport();
  await expect(page.getByText("Retired post")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Manage post" })).toHaveCount(0);
  expect(state.deleted).toBe(true);
  expect(state.permanent).toBe(false);
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith("orbit:media-deletions:")))).toEqual([]);
});

for (const start of ["/me/", "/activity/"]) {
  test(`Back from Create protects unsaved media without trapping a clean editor (from ${start})`, async ({ page, baseURL }) => {
    const state = await services(page, baseURL);
    await login(page, start);
    const create = page.getByRole("banner").getByRole("link", { name: "Create post", exact: true });
    const editor = page.getByRole("dialog");
    await create.click();
    await expect(editor).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(start);
    await expect(editor).not.toBeVisible();

    await create.click();
    await editor.getByLabel("Attach media").setInputFiles("orbit/apps/web/public/editorial/01.webp");
    await editor.getByRole("textbox").fill("Keep this unsaved caption");
    const prompt = page.waitForEvent("dialog");
    await page.evaluate(() => history.back());
    const warning = await prompt;
    expect(warning.message()).toContain("Discard your unsaved changes");
    await warning.dismiss();
    await expect(page).toHaveURL("/me/?create=1");
    await expect(editor.getByRole("textbox")).toHaveValue("Keep this unsaved caption");
    await expect(editor.getByRole("img")).toHaveAttribute("alt", "01.webp");
    page.once("dialog", dialog => dialog.accept());
    await page.goBack();
    await expect(page).toHaveURL(start);
    await expect(editor).not.toBeVisible();
    if (start === "/me/") {
      await page.getByRole("button", { name: /Drafts/ }).click();
      await expect(page.getByText("No drafts yet")).toBeVisible();
    }
    expect(state.uploaded).toBe(0);
    expect(state.submissions).toHaveLength(0);
  });
}

test("Studio explains location data before file selection and About clarifies local drafts", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  await page.goto("/about/#privacy");
  const privacy = page.locator("#privacy");
  await expect(privacy).toContainText("upload a copy without location data");
  await expect(privacy).toContainText("only in this browser. Signing out leaves them here.");

  await login(page);
  await page.getByRole("button", { name: "New post" }).tap();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Attach media")).toHaveAccessibleDescription(/10 MB.*JPEG.*location data.*sharing options/i);
  const hint = dialog.getByText(/Original files can include location data/);
  await expect(hint).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 874, height: 292 });
  await expect(hint).toBeInViewport({ ratio: 1 });
  expect(state.uploaded).toBe(0);
});

test("Review post shows the account, private photo order and cover without starting an upload", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  await login(page);
  await page.getByRole("button", { name: "New post" }).tap();
  const dialog = page.getByRole("dialog");
  const attach = dialog.getByLabel("Attach media");
  const caption = dialog.getByPlaceholder("Write a caption…");
  const review = dialog.getByRole("button", { name: "Review post" });
  const photos = dialog.getByRole("region", { name: "Restricted content" }).getByRole("list", { name: "Photo order" });
  const filenames = ["01.webp", "02.webp", "03.webp"];
  await attach.setInputFiles(filenames.map(name => "orbit/apps/web/public/editorial/" + name));
  await dialog.getByRole("button", { name: "Move item 2 earlier" }).tap();
  await caption.fill("Three frames at dusk.");
  await dialog.getByRole("button", { name: "Add public preview" }).tap();
  await dialog.getByLabel("Public preview").fill("A glimpse of the weekend.");
  await review.tap();
  await expect(dialog.getByText("Posting as @" + viewer.username)).toBeVisible();
  await expect(dialog.getByRole("region", { name: "Public preview" }).locator("img, video")).toHaveCount(0);
  await expect(photos.getByRole("listitem")).toHaveText(["Cover", "2", "3"]);
  const images = photos.getByRole("img");
  await expect(images.first()).toHaveAttribute("alt", "02.webp");
  await expect(images.nth(1)).toHaveAttribute("alt", "01.webp");
  await expect(images.last()).toHaveAttribute("alt", "03.webp");
  await expect(images.first()).toHaveAttribute("src", /^blob:/);
  await expect.poll(() => images.evaluateAll(nodes => nodes.every(node => (node as HTMLImageElement).naturalWidth > 0))).toBe(true);
  await expect(dialog.getByRole("button", { name: "Publish" })).toBeEnabled();
  await dialog.getByRole("button", { name: "Edit post" }).press("Enter");
  await expect(caption).toHaveValue("Three frames at dusk.");
  await attach.setInputFiles(["04", "05", "06", "07", "08", "09"].map(id => "orbit/apps/web/public/editorial/" + id + ".webp"));
  await attach.setInputFiles({
    name: "x".repeat(180) + ".webp", mimeType: "image/webp", buffer: await readFile("orbit/apps/web/public/editorial/10.webp"),
  });
  await caption.fill("x".repeat(2200));
  await review.tap();
  await expect(images).toHaveCount(10);
  await expect(images.first()).toHaveAttribute("alt", "02.webp");
  await expect(photos.getByRole("listitem").last()).toHaveText("10");
  for (const viewport of [{ width: 320, height: 568 }, { width: 667, height: 305 }]) {
    await page.setViewportSize(viewport);
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await dialog.getByRole("button", { name: "Publish" }).focus();
    await expect(dialog.getByRole("button", { name: "Publish" })).toBeInViewport({ ratio: 1 });
  }
  expect(state.uploaded).toBe(0);
  expect(state.submissions).toEqual([]);
});

test("Review post keeps the video local and paused, then releases the URL on Edit", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.paymentsReady = true;
  await login(page);
  await page.getByRole("button", { name: "New post" }).tap();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Attach media").setInputFiles("orbit/apps/web/public/editorial/motion.mp4");
  await dialog.getByRole("button", { name: "Members", exact: true }).tap();
  await dialog.getByRole("button", { name: "Add public preview" }).tap();
  await dialog.getByLabel("Public preview").fill("An experiment in motion");
  await dialog.getByRole("button", { name: "Review post" }).tap();
  const restricted = dialog.getByRole("region", { name: "Restricted content" });
  await expect(restricted).toContainText("Members only");
  const clip = restricted.locator("video");
  await expect(clip).toHaveAttribute("src", /^blob:/);
  await expect.poll(() => clip.evaluate(node => (node as HTMLVideoElement).readyState)).toBeGreaterThan(0);
  await expect(clip).toHaveJSProperty("controls", true);
  await expect(clip).toHaveJSProperty("autoplay", false);
  await expect(clip).toHaveJSProperty("paused", true);
  const source = await clip.getAttribute("src");
  await dialog.getByRole("button", { name: "Edit post" }).tap();
  await expect(dialog.getByLabel("Public preview")).toHaveValue("An experiment in motion");
  expect(await page.evaluate(async url => {
    try { return (await fetch(url)).ok; } catch { return false; }
  }, source!)).toBe(false);
  expect(state.uploaded).toBe(0);
  expect(state.submissions).toEqual([]);
});
