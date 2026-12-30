import { expect, test, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";
import type { MembershipsResponse } from "../apps/web/src/features/billing/billing";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

type Status = MembershipsResponse["creatorStatus"] | "error";

async function studio(page: Page, baseURL: string, status: Status) {
  const origin = new URL(baseURL).origin;
  const state = {
    status,
    calls: [] as string[],
    holdCheck: undefined as Promise<void> | undefined,
  };
  const postId = "post_preflight";
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const send = (json: unknown, status = 200) => route.fulfill({ status, json, headers: cors });
    if (url.origin === origin && url.pathname === "/__media") {
      state.calls.push("upload");
      return send({});
    }
    if (url.origin === origin) return route.continue();
    if (request.method() === "OPTIONS") return send({});
    if (["identitytoolkit.googleapis.com", "securetoken.googleapis.com"].includes(url.hostname)) {
      return mockIdentity(route);
    }
    if (!request.headers().authorization?.startsWith("Bearer ")) return send({}, 401);
    switch (url.pathname) {
      case "/me": return send({ status: "ready", user: viewer });
      case "/profiles/tester": return send({ profile: { ...viewer, counts: { posts: 0, likes: "0" } } });
      case "/profiles/tester/posts": return send({ posts: [] });
      case "/me/memberships":
        state.calls.push("check" + url.search);
        await state.holdCheck;
        return state.status === "error" ? send({}, 503) : send({
          enabled: state.status !== "disabled",
          creatorStatus: state.status,
          acceptingNewMemberships: false,
          memberships: [],
          nextCursor: "personal-history-page",
        });
      case "/posts/upload":
        state.calls.push("reserve");
        return send({
          postId, media: [{
            type: "IMAGE", position: 0, mediaId: "test", originalKey: "test", contentType: "image/webp",
            upload: { url: origin + "/__media", fields: {} },
          }],
        });
      case "/posts":
        state.calls.push("publish:" + request.postDataJSON().visibility);
        return send({ post: { postId, status: "PROCESSING" } }, 201);
      case "/posts/" + postId:
        return send({ post: { postId, status: "READY" } });
      default: return route.fallback();
    }
  });
  await login(page);
  const start = page.getByRole("button", { name: "New post" });
  await expect(start).toBeVisible();
  const dialog = page.getByRole("dialog");
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  const attach = () => dialog.getByLabel("Attach media").setInputFiles("orbit/apps/web/public/editorial/06.webp");
  return { state, start, dialog, button, attach };
}

test("disabled billing does not blame the creator or block public posts", async ({ page, baseURL }) => {
  const { state, start, dialog, button, attach } = await studio(page, baseURL!, "disabled");
  expect(state.calls).toEqual([]);
  await start.click();
  await expect(dialog.getByText("Paid memberships aren’t available right now.")).toBeVisible();
  await expect(dialog).not.toContainText(/connect|payout/i);
  await expect(button("Members")).toBeDisabled();
  await attach();
  await button("Public").click();
  await button("Publish").click();
  await expect(dialog.getByText("Your post is live.")).toBeVisible();
  expect(state.calls).toEqual(["check", "reserve", "upload", "publish:PUBLIC"]);
});

test("loading, missing setup and pending payouts give distinct guidance", async ({ page, baseURL }) => {
  const { state, start, dialog, button } = await studio(page, baseURL!, "unlinked");
  let release!: () => void;
  state.holdCheck = new Promise(resolve => { release = resolve; });
  await start.click();
  try {
    await expect(dialog.getByText("Checking paid memberships…")).toBeVisible();
    await expect(button("Members")).toBeDisabled();
  } finally {
    release();
  }
  await expect(dialog.getByText(/connect Stripe payouts/)).toBeVisible();
  await expect(button("Members")).toBeDisabled();
  state.status = "pending";
  await page.reload();
  await start.click();
  await expect(dialog.getByText(/Payout setup is pending/)).toBeVisible();
  await expect(button("Members")).toBeDisabled();
  state.status = "ready";
  await button("Check again").click();
  await expect(button("Members")).toBeEnabled();
  expect(state.calls).toEqual(["check", "check", "check"]);
});

test("an unavailable payout check can be retried without blocking follower posts", async ({ page, baseURL }) => {
  const { state, start, dialog, button, attach } = await studio(page, baseURL!, "unavailable");
  await start.click();
  await expect(dialog.getByText(/temporarily unavailable/)).toBeVisible();
  await expect(button("Members")).toBeDisabled();
  state.status = "error";
  await button("Check again").click();
  await expect(dialog.getByText(/Couldn’t verify paid memberships/)).toBeVisible();
  await attach();
  await button("Publish").click();
  await expect(dialog.getByText("Your post is live.")).toBeVisible();
  expect(state.calls).toEqual(["check", "check", "reserve", "upload", "publish:FOLLOWERS"]);
});

test("a stale members-only post checks eligibility after preview confirmation and before quota use", async ({ page, baseURL }) => {
  const { state, start, dialog, button, attach } = await studio(page, baseURL!, "ready");
  await start.click();
  await attach();
  await button("Members").click();
  await dialog.getByRole("textbox").fill("Subscriber notes");
  await button("Add public preview").click();
  await dialog.getByLabel("Public preview").fill("Behind the scenes");
  state.status = "pending";
  await button("Review post").click();
  await expect(dialog.getByText("Members only")).toBeVisible();
  expect(state.calls).toEqual(["check"]);
  await button("Publish").click();
  await expect(dialog.getByRole("alert")).toContainText("Payout setup is pending");
  await expect(dialog.getByRole("alert")).toBeInViewport({ ratio: 1 });
  await expect(button("Members")).toHaveAttribute("aria-pressed", "true");
  await expect(button("Review post")).toBeDisabled();
  await expect(dialog.getByLabel("Public preview")).toHaveValue("Behind the scenes");
  await expect(dialog.getByPlaceholder("Write a caption…")).toHaveValue("Subscriber notes");
  expect(state.calls).toEqual(["check", "check"]);
  state.status = "ready";
  await button("Check again").click();
  await button("Review post").click();
  await button("Publish").click();
  await expect(dialog.getByText("Your post is live.")).toBeVisible();
  // Enrollment is paused, but existing members can still receive posts.
  expect(state.calls).toEqual(["check", "check", "check", "check", "reserve", "upload", "publish:MEMBERS"]);
});

test("a billing outage on Publish preserves the selected audience and draft", async ({ page, baseURL }) => {
  const { state, start, dialog, button, attach } = await studio(page, baseURL!, "ready");
  await start.click();
  await attach();
  await button("Members").click();
  state.status = "error";
  await button("Publish").click();
  await expect(dialog.getByRole("alert")).toContainText("Couldn’t verify paid memberships");
  await expect(button("Members")).toHaveAttribute("aria-pressed", "true");
  await expect(button("Publish")).toBeDisabled();
  await expect(button("Draft saved")).toBeVisible();
  expect(state.calls).toEqual(["check", "check"]);
});

test("canceling a pending membership check never reserves an upload", async ({ page, baseURL }) => {
  const { state, start, dialog, button, attach } = await studio(page, baseURL!, "ready");
  await start.click();
  await attach();
  await button("Members").click();
  let release!: () => void;
  state.holdCheck = new Promise(resolve => { release = resolve; });
  await button("Publish").click();
  try {
    await expect.poll(() => state.calls).toEqual(["check", "check"]);
    await expect(dialog.getByText("Checking paid memberships…")).toBeVisible();
    await button("Cancel upload").click();
    await expect(dialog.getByRole("alert")).toContainText("Upload canceled");
  } finally {
    release();
  }
  await expect(button("Members")).toHaveAttribute("aria-pressed", "true");
  await expect(button("Publish")).toBeEnabled();
  expect(state.calls).toEqual(["check", "check"]);
});
