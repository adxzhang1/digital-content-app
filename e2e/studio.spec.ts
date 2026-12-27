import { expect, test, type Page } from "@playwright/test";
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
    submissions: [] as string[],
    deleted: false,
    permanent: false,
    visibility: "",
    caption: "",
    insights: { asOf: "2026-11-30T18:00:00Z", partial: false, posts: [] } as Insights,
  };
  const postId = "post_test";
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
      visibility: state.visibility,
      createdAt: "2026-07-12T18:00:00Z",
      status: "READY",
      likeCount: 42,
      commentCount: 6,
      thumbnail: { type: "IMAGE", url: "/editorial/02.webp" },
      mediaCount: 2,
    }] : [];
    switch (url.pathname) {
      case "/me":
        return send({ status: "ready", user: viewer });
      case "/me/memberships":
        return send({ enabled: false, creatorStatus: "disabled", memberships: [] });
      case "/me/insights":
        return send(state.insights);
      case "/profiles/tester":
        return send({ profile: { ...viewer, bio: "", counts: { posts: posts.length, likes: posts.length ? "42" : "0" } } });
      case "/profiles/tester/posts":
        return send({ posts });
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
        if (state.failSubmit) return send({}, 503);
        state.visibility = request.postDataJSON().visibility;
        state.caption = request.postDataJSON().caption;
        return send({ post: { postId, status: "PROCESSING" } }, 201);
      case "/posts/post_test":
        return send({ post: { postId, status: state.visibility ? "READY" : "UPLOADING" } });
      case "/profiles/tester/posts/post_test":
        if (request.method() === "DELETE") {
          state.deleted = true;
          state.permanent = url.searchParams.get("deleteMode") === "force";
        }
        if (request.method() === "PATCH") state.caption = request.postDataJSON().caption;
        return send({ post: { postId, caption: state.caption } });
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
    "apps/web/public/editorial/01.webp",
    "apps/web/public/editorial/02.webp",
  ]);
  await dialog.getByRole("button", { name: "Move item 2 earlier" }).click();
  await dialog.getByRole("textbox").fill("A second take");
  await dialog.getByRole("button", { name: "Public" }).click();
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
  await expect(dialog.getByText("Your post is live.")).toBeVisible();
  expect(state.uploaded).toBe(2);
  expect(state.visibility).toBe("PUBLIC");
  await dialog.getByRole("button", { name: "Back to posts" }).click();
  await expect(page.getByText("A third take")).toBeVisible();
  await page.getByRole("button", { name: /Drafts/ }).click();
  await expect(page.getByText("No drafts yet")).toBeVisible();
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
  await page.getByLabel("Attach media").setInputFiles("apps/web/public/editorial/01.webp");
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
  await editor.getByLabel("Attach media").setInputFiles("apps/web/public/editorial/01.webp");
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
  state.failSubmit = true;
  await login(page);
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "New post" }).click();
  await dialog.getByLabel("Attach media").setInputFiles("apps/web/public/editorial/02.webp");
  await dialog.getByRole("textbox").fill("Once only");
  await dialog.getByRole("button", { name: "Publish" }).click();
  await expect(dialog.getByRole("button", { name: "Finish publishing" })).toBeVisible();
  // A fresh tab cannot rely on sessionStorage to find the reservation.
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await page.getByRole("button", { name: /Drafts/ }).click();
  await page.getByText("Once only").click();
  state.failSubmit = false;
  await dialog.getByRole("button", { name: "Finish publishing" }).click();
  await expect(dialog.getByText("Your post is live.")).toBeVisible();
  expect(state.uploaded).toBe(1);
  expect(state.visibility).toBe("FOLLOWERS");
  expect(state.submissions).toHaveLength(2);
  expect(state.submissions[0]).toBe(state.submissions[1]);
  expect(state.submissions[0]).not.toContain("test-upload-grant");
});

test("creators on shared devices can opt out of recovery before publishing", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.failUpload = true;
  await login(page);
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "New post" }).click();
  await dialog.getByLabel("Attach media").setInputFiles("apps/web/public/editorial/01.webp");
  await dialog.getByRole("checkbox", { name: /recovery draft/ }).uncheck();
  await dialog.getByRole("button", { name: "Publish" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Media upload failed");
  await dialog.getByRole("button", { name: "Close new post" }).click();
  await dialog.getByRole("button", { name: "Discard changes" }).click();
  await page.reload();
  await page.getByRole("button", { name: /Drafts/ }).click();
  await expect(page.getByText("No drafts yet")).toBeVisible();
});
