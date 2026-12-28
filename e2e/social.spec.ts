import { test, expect, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

const post = {
  postId: "post_record",
  profileId: "p_creator",
  status: "READY",
  createdAt: "2026-10-21T12:00:00.000Z",
  caption: "At the trailhead.",
  profile: {
    username: "trails",
    displayName: "The Trails",
    profileId: "p_creator",
  },
  visibility: "PUBLIC",
  media: [{ mediaId: "cover", type: "IMAGE", position: 0, url: "/editorial/05.webp" }],
  mediaCount: 1,
  likeCount: 0,
  liked: false,
  saved: false,
};

async function socialMocks(page: Page, baseURL?: string) {
  const origin = new URL(baseURL!).origin;
  const state = { saved: false, liked: false, reported: "", comment: "", socialRequests: 0 };
  await page.route("**/*", async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === origin) return route.continue();
    if (["securetoken.googleapis.com", "identitytoolkit.googleapis.com"].includes(url.hostname)) {
      return mockIdentity(route);
    }
    const send = (json: unknown) => route.fulfill({ json, headers: cors });
    if (req.method() === "OPTIONS") return send({});
    if (url.pathname === "/discover") return send({ posts: [] });
    if (/\/(like|saved|comments|reports)(\/|$)/.test(url.pathname)) state.socialRequests++;
    if (!req.headers().authorization?.startsWith("Bearer ")) return route.abort();
    switch (url.pathname) {
      case "/me": return send({ status: "ready", user: viewer });
      case "/feed": return send({ posts: [post] });
      case "/subscriptions/profile/p_creator": return send({ subscribed: false });
      case "/profiles/trails/posts/post_record": return send({ post });
      case "/profiles/trails/posts/post_record/like":
        state.liked = req.method() === "POST";
        return send({ liked: state.liked, likeCount: Number(state.liked) });
      case "/posts/post_record/saved":
        if (req.method() !== "GET") state.saved = req.method() === "PUT";
        return send({ saved: state.saved });
      case "/me/saved":
        if (url.searchParams.get("cursor") === "next") return send({ saved: [{ postId: "missing" }] });
        return send({
          saved: state.saved ? [{
            username: "trails", postId: post.postId, caption: post.caption, thumbnail: post.media[0].url,
          }] : [],
          nextCursor: "next",
        });
      case "/posts/post_record/comments":
        if (req.method() === "POST") {
          state.comment = req.postDataJSON().body;
          return send({ commentId: "c1" });
        }
        return send({
          comments: state.comment ? [{
            commentId: "c1", body: state.comment, displayName: viewer.displayName,
            username: viewer.username, canDelete: true, createdAt: "2026-10-21T12:10:00Z",
          }] : [],
          commentCount: Number(Boolean(state.comment)),
        });
      case "/posts/post_record/comments/c1":
        if (req.method() !== "DELETE") return route.abort();
        state.comment = "";
        return send({ commentId: "c1" });
      case "/posts/post_record/reports":
        state.reported = req.postDataJSON().reason;
        return send({ received: true });
      default: return route.abort();
    }
  });
  return state;
}

test("editorial notes, hearts and saves stay on the device across navigation", async ({ page, baseURL }) => {
  const state = await socialMocks(page, baseURL);
  await page.goto("/?post=orbit-1");
  const actions = page.getByRole("article", { name: "Post by Mia Reyes" });
  await actions.getByRole("button", { name: "Like post" }).tap();
  await actions.getByRole("button", { name: "Save post" }).tap();
  await actions.getByRole("button", { name: "Guest notes" }).tap();
  const dialog = page.getByRole("dialog", { name: "Guest notes" });
  const guestScope = "Anyone using this browser while signed out can read these notes.";
  await expect(dialog.getByText(guestScope)).toBeInViewport();
  await expect(dialog.getByRole("textbox")).toHaveAccessibleDescription(guestScope);
  await expect(dialog.getByRole("textbox")).toHaveAttribute("placeholder", "Add a note…");
  await dialog.getByRole("textbox").fill("Bring the 35mm lens.");
  await dialog.getByRole("button", { name: "Close" }).tap();
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain("Bring the 35mm lens.");
  await actions.getByRole("button", { name: "Guest notes" }).tap();
  await expect(dialog.getByRole("textbox")).toHaveValue("Bring the 35mm lens.");
  await dialog.getByRole("textbox").tap();
  await page.setViewportSize({ width: 874, height: 293 });
  await expect(dialog.getByRole("textbox")).not.toBeFocused();
  await expect(dialog.getByRole("textbox")).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dialog.getByRole("textbox")).toHaveValue("Bring the 35mm lens.");
  await dialog.getByRole("button", { name: "Save note" }).tap();
  await expect(dialog.getByText("Bring the 35mm lens.")).toBeVisible();
  await expect(dialog.getByRole("textbox")).toHaveValue("");
  await expect(dialog.getByText("Guest", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).tap();
  await page.goto("/saved/");
  await page.getByRole("link", { name: /Open post by @/ }).tap();
  await expect(actions.getByRole("button", { name: "Unlike post" })).toBeVisible();
  await actions.getByRole("button", { name: "Guest notes" }).tap();
  await dialog.getByRole("button", { name: "Delete note" }).tap();
  await dialog.getByText("Delete note", { exact: true }).tap();
  await expect(dialog.getByText("No notes yet")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).tap();
  await actions.getByRole("button", { name: "Remove from saved" }).tap();
  await page.goto("/saved/");
  await expect(page.getByText("Save your favorites")).toBeVisible();
  expect(state.socialRequests).toBe(0);
});

test("guest Saved shows browser visibility before cards in grid, list and empty layouts", async ({ page, baseURL }) => {
  const state = await socialMocks(page, baseURL);
  await page.addInitScript(() => {
    localStorage.setItem("orbit:editorial:v1:guest", JSON.stringify({
      "orbit-1": { saved: true },
      "orbit-10": { saved: true },
    }));
  });
  await page.goto("/saved/");
  const main = page.getByRole("main");
  const scope = main.getByText("Anyone using this browser can see guest saves.", { exact: true });
  const cards = main.getByRole("link", { name: /Open post by @/ });
  await expect(main.getByText("Guest", { exact: true })).toBeVisible();
  await expect(main.getByText("Private", { exact: true })).toHaveCount(0);
  await expect(cards).toHaveCount(2);
  for (const name of ["Grid view", "List view"]) {
    const control = main.getByRole("button", { name });
    await control.tap();
    await expect(control).toHaveAttribute("aria-pressed", "true");
    await expect(scope).toBeInViewport({ ratio: 1 });
    const label = (await scope.boundingBox())!;
    const first = (await cards.first().boundingBox())!;
    const second = (await cards.last().boundingBox())!;
    expect(first.y).toBeGreaterThan(label.y + label.height);
    if (name === "Grid view") expect(first.y).toBe(second.y);
    else expect(first.x).toBe(second.x);
  }
  const remove = main.getByRole("button", { name: /Remove .* from saved/ });
  await remove.first().tap();
  await expect(cards).toHaveCount(1);
  await remove.tap();
  await expect(main.getByText("Save your favorites")).toBeVisible();
  await expect(main.getByText(/bookmark on an Orbit Original/)).toBeVisible();
  await expect(scope).toBeInViewport({ ratio: 1 });
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 650 }]) {
    await page.setViewportSize(viewport);
    const browse = (await main.getByRole("link", { name: "Browse posts" }).boundingBox())!;
    const nav = (await page.getByRole("navigation", { name: "Mobile" }).boundingBox())!;
    const signIn = (await main.getByText("Sign in to sync saved creator posts.").boundingBox())!;
    expect(Math.abs(browse.x + browse.width / 2 - viewport.width / 2)).toBeLessThan(2);
    expect(browse.y + browse.height).toBeLessThan(nav.y);
    expect(signIn.y + signIn.height).toBeLessThan(nav.y);
  }
  expect(state.socialRequests).toBe(0);
});

test("importing guest Originals copies only reviewed saves and follows, keeping likes and notes separate", async ({ page, baseURL }) => {
  await socialMocks(page, baseURL);
  const writes: string[] = [];
  page.on("request", request => {
    if (/\/(subscriptions|saved|like|comments)(\/|$)/.test(new URL(request.url()).pathname) &&
      !["GET", "HEAD", "OPTIONS"].includes(request.method())) writes.push(request.url());
  });
  const mia = page.getByRole("article", { name: "Post by Mia Reyes" });
  const dialog = page.getByRole("dialog");
  const review = page.getByRole("button", { name: "Import guest Originals", exact: true });
  const copy = dialog.getByRole("button", { name: "Copy selected" });
  const bookmark = dialog.getByRole("checkbox", { name: /Save post by @miareyes/ });
  const follow = dialog.getByRole("checkbox", { name: "Follow @miareyes" });
  const saved = page.getByRole("link", { name: /Open post by @miareyes/ });
  async function addNote(text: string, label: "Guest notes" | "Your notes") {
    await mia.getByRole("button", { name: label }).tap();
    await expect(dialog).toHaveAccessibleName(label);
    await dialog.getByRole("textbox").fill(text);
    await dialog.getByRole("button", { name: "Save note" }).tap();
    await expect(dialog.getByText(text, { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).tap();
  }
  await page.goto("/?post=orbit-1");
  await mia.getByRole("button", { name: "Follow", exact: true }).tap();
  await expect(mia.getByText("Guest · this browser")).toBeVisible();
  await mia.getByRole("button", { name: "Like post" }).tap();
  await expect(mia.getByText("Liked as a guest in this browser")).toBeVisible();
  await mia.getByRole("button", { name: "Save post" }).tap();
  await expect(mia.getByText("Saved as a guest in this browser")).toBeVisible();
  await addNote("Guest note", "Guest notes");

  await login(page, "/?post=orbit-1");
  await expect(mia.getByRole("button", { name: "Save post" })).toBeEnabled();
  await addNote("Signed-in note", "Your notes");
  await page.goto("/saved/");
  await expect(page.locator("main header")).toContainText("@" + viewer.username);
  await expect(page.locator("main header")).toContainText("Creator posts sync across devices. Orbit Originals stay in this browser.");
  await expect(page.locator("main header")).not.toContainText("Guest");
  await review.tap();
  await expect(dialog).toContainText("shared device");
  await expect(dialog).not.toContainText("Guest note");
  await expect(copy).toBeDisabled();
  await bookmark.check();
  await dialog.getByRole("button", { name: "Close import guest originals" }).tap();
  await expect(saved).toHaveCount(0);
  await review.tap();
  await expect(copy).toBeDisabled();
  await bookmark.check();
  await expect(follow).not.toBeChecked();
  await copy.tap();
  await saved.tap();
  await expect(mia.getByRole("button", { name: "Follow", exact: true })).toBeEnabled();
  await expect(mia.getByRole("button", { name: "Like post" })).toBeVisible();
  await mia.getByRole("button", { name: "Your notes" }).tap();
  await expect(dialog.getByRole("textbox")).toHaveAccessibleDescription("These notes stay in this browser under your account.");
  await expect(dialog.getByText("Signed-in note")).toBeVisible();
  await expect(dialog.getByText("Guest note", { exact: true })).toHaveCount(0);

  await page.goto("/saved/");
  await review.tap();
  await expect(bookmark).toHaveCount(0);
  await follow.check();
  await copy.tap();
  await expect(review).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Open Following" })).toHaveAttribute("href", "/?tab=following");
  await saved.tap();
  await expect(mia.getByRole("button", { name: "Following", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "More", exact: true }).tap();
  await page.getByRole("button", { name: "Sign out" }).tap();
  await expect(page).toHaveURL("/");
  await expect(mia.getByRole("button", { name: "Remove from saved" })).toBeVisible();
  await mia.getByRole("button", { name: "Guest notes" }).tap();
  await expect(dialog.getByText("Guest note", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Signed-in note")).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("member can react, manage comments, report a post and review saved items", async ({ page, baseURL }) => {
  const state = await socialMocks(page, baseURL);
  // The reporter sees the full post even though there is also a public preview.
  const unlocked = { ...post, visibility: "MEMBERS", locked: false, publicPreview: "Trail diary" };
  await page.route("**/feed", route => route.fulfill({ headers: cors, json: { posts: [unlocked] } }));
  await page.route("**/profiles/trails/posts/post_record", route => route.fulfill({ headers: cors, json: { post: unlocked } }));
  await login(page, "/");
  const actions = page.getByRole("article", { name: "Post by The Trails" });
  await expect(actions).toContainText(post.caption);
  await actions.getByRole("button", { name: "Like post" }).tap();
  await actions.getByRole("button", { name: "Save post" }).tap();
  await actions.getByRole("button", { name: "Comments" }).tap();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("Where was this?");
  await dialog.getByRole("button", { name: "Post comment" }).tap();
  await expect(dialog.getByText("Where was this?")).toBeVisible();
  await expect(dialog.getByRole("button", { name: /Report comment/ })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Delete comment" }).tap();
  await dialog.getByText("Delete comment", { exact: true }).tap();
  await expect(dialog.getByText("No comments yet")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).tap();
  await actions.getByRole("button", { name: "More options" }).tap();
  await dialog.getByRole("button", { name: "Report post" }).tap();
  await dialog.getByLabel("Spam or scams").check();
  const submission = page.waitForRequest(req => req.url().endsWith("/posts/post_record/reports") && req.method() === "POST");
  await dialog.getByRole("button", { name: "Submit report" }).tap();
  expect((await submission).postDataJSON()).toEqual({ reason: "spam", target: "post" });
  await expect(dialog.getByText("Report received")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).tap();
  expect(state).toMatchObject({ saved: true, liked: true, comment: "", reported: "spam" });
  await page.goto("/saved/");
  const card = page.getByRole("link", { name: /Open post by @trails/ });
  await expect(card).toHaveAttribute("href", "/profiles/trails/posts/post_record/");
  await page.getByRole("button", { name: "Load more" }).tap();
  await expect(page.getByText("Post unavailable")).toBeVisible();
  await page.getByRole("button", { name: /Remove @trails/ }).tap();
  await expect(card).toHaveCount(0);
  expect(state.saved).toBe(false);
});

test("the queue never requests follow state beyond the active and adjacent posts", async ({ page, baseURL }) => {
  await socialMocks(page, baseURL);
  const profiles = Array.from({ length: 5 }, (_, i) => ({
    ...post, postId: "post_" + i, profileId: "p_" + i,
    profile: { ...post.profile, username: "artist" + i, profileId: "p_" + i },
  }));
  const reads = new Set<string>();
  await page.route("**/feed", route => route.fulfill({ headers: cors, json: { posts: profiles } }));
  await page.route("**/subscriptions/profile/*", route => {
    if (route.request().method() === "GET") reads.add(new URL(route.request().url()).pathname.split("/").pop()!);
    return route.fulfill({ headers: cors, json: { subscribed: false } });
  });
  await login(page, "/");
  await expect(page.getByRole("article").first()).toContainText("@artist0");
  // The timeline mounts the active and next post. Queue previews
  // must not issue any additional subscription queries.
  await expect.poll(() => [...reads].sort()).toEqual(["p_0", "p_1"]);
  await expect(page.locator('aside[aria-label="Discover"]')).toHaveCount(0);
  await page.setViewportSize({ width: 1300, height: 900 });
  await expect(page.getByRole("heading", { name: "Up next" })).toBeVisible();
  expect([...reads].sort()).toEqual(["p_0", "p_1"]);
  await page.getByRole("button", { name: "View post by @artist3" }).click();
  await expect(page.getByRole("article")).toContainText("@artist3");
  await expect.poll(() => [...reads].sort()).toEqual(["p_0", "p_1", "p_2", "p_3", "p_4"]);
});

test("the composer tracks the visible area above a mobile keyboard", async ({ page, baseURL }) => {
  await socialMocks(page, baseURL);
  await page.goto("/?post=orbit-1");
  await page.getByRole("button", { name: "Guest notes" }).tap();
  const input = page.getByRole("textbox", { name: "Add a note" });
  await input.fill("Unsent draft");
  const save = page.getByRole("button", { name: "Save note" });
  // Chrome's mobile emulation has no software keyboard. Replay the viewport
  // events observed in Safari, including a second pan after initial focus.
  for (const [top, height] of [[0, 400], [132, 397], [45, 68]]) {
    await page.evaluate(({ top, height }) => {
      const viewport = window.visualViewport!;
      Object.defineProperties(viewport, {
        offsetTop: { configurable: true, value: top },
        height: { configurable: true, value: height },
      });
      viewport.dispatchEvent(new Event("resize"));
      viewport.dispatchEvent(new Event("scroll"));
    }, { top, height });
    for (const element of [input, save]) {
      const box = await element.boundingBox();
      expect(box!.y).toBeGreaterThanOrEqual(top);
      expect(box!.y + box!.height).toBeLessThanOrEqual(top + height);
    }
  }
  await save.tap();
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Reflect.deleteProperty(viewport, "offsetTop");
    Reflect.deleteProperty(viewport, "height");
    viewport.dispatchEvent(new Event("resize"));
  });
  await expect(page.getByText("Unsent draft")).toBeVisible();
});

test("stale Safari viewport dimensions affect the sheet only while typing", async ({ page, baseURL }) => {
  await socialMocks(page, baseURL);
  await login(page, "/");
  const open = page.getByRole("article", { name: "Post by The Trails" }).getByRole("button", { name: "Comments" });
  const dialog = page.getByRole("dialog", { name: "Comments" });
  const input = dialog.getByRole("textbox");
  // After rotation Safari can leave this size in place even though the
  // keyboard is gone, then emit no resize at all when focus changes.
  await page.evaluate(() => {
    Object.defineProperties(window.visualViewport!, {
      height: { configurable: true, value: 240 },
      offsetTop: { configurable: true, value: 12 },
    });
  });
  const bottom = () => dialog.evaluate(sheet => Math.round(sheet.getBoundingClientRect().bottom));
  await open.tap();
  await expect(input).toBeVisible();
  await expect.poll(bottom).toBe(844);
  await input.fill("A thought about this photo");
  await expect.poll(bottom).toBe(252);
  await input.blur();
  await expect.poll(bottom).toBe(844);
  await expect(dialog).not.toHaveAttribute("style", /--visible-/);
  await input.focus();
  await expect.poll(bottom).toBe(252);
  await dialog.getByRole("button", { name: "Close" }).tap();
  await expect(dialog).toHaveCount(0);
  await open.tap();
  await expect(input).toHaveValue("A thought about this photo");
  await expect.poll(bottom).toBe(844);
  await dialog.getByRole("button", { name: "Post comment" }).tap();
  await expect(dialog.getByText("A thought about this photo")).toBeVisible();
  await expect(input).toHaveValue("");
  await dialog.getByRole("button", { name: "Close" }).tap();
  await open.tap();
  await expect(input).toHaveValue("");
});

test("a same-session history return keeps the selected post and its private draft", async ({ page, baseURL }) => {
  await socialMocks(page, baseURL);
  await login(page, "/");
  await expect(page.getByRole("article", { name: "Post by The Trails" })).toBeInViewport();
  await page.keyboard.press("ArrowDown");
  const mia = page.getByRole("article", { name: "Post by Mia Reyes" });
  await expect(mia).toBeInViewport({ ratio: .98 });
  await mia.getByRole("button", { name: "Your notes" }).tap();
  const dialog = page.getByRole("dialog");
  const input = dialog.getByRole("textbox");
  await input.fill("Private unsent note");
  const concealed = await page.evaluate(() => {
    const sheet = document.querySelector("dialog[open]")!;
    const draft = sheet.querySelector("textarea, input")!;
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    return [document.body, sheet, draft].map(node => getComputedStyle(node).visibility)
      .concat(getComputedStyle(sheet, "::backdrop").visibility);
  });
  expect(concealed).toEqual(["hidden", "hidden", "hidden", "hidden"]);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await expect(input).toBeVisible();
  await expect(input).toHaveValue("Private unsent note");
  await dialog.getByRole("button", { name: "Close" }).tap();
  await expect(mia).toBeInViewport({ ratio: .98 });
});

test("an unsent draft is discarded when leaving a post or signing out in another tab", async ({ page, baseURL }) => {
  const state = await socialMocks(page, baseURL);
  await login(page, "/");
  const article = page.getByRole("article", { name: "Post by The Trails" });
  const mia = page.getByRole("article", { name: "Post by Mia Reyes" });
  const dialog = page.getByRole("dialog");
  const input = dialog.getByRole("textbox");
  const close = dialog.getByRole("button", { name: "Close" });
  const comments = article.getByRole("button", { name: "Comments" });
  await comments.tap();
  await input.fill("Unsent comment");
  await close.tap();
  await page.keyboard.press("ArrowDown");
  await expect(mia).toBeInViewport({ ratio: .98 });
  await mia.getByRole("button", { name: "Your notes" }).tap();
  await expect(input).toHaveValue("");
  await close.tap();
  await page.keyboard.press("ArrowUp");
  await expect(article).toBeInViewport({ ratio: .98 });
  await comments.tap();
  await expect(input).toHaveValue("");
  await close.tap();
  await page.keyboard.press("ArrowDown");
  await expect(mia).toBeInViewport({ ratio: .98 });
  await mia.getByRole("button", { name: "Your notes" }).tap();
  await input.fill("Unsent account note");
  const tab = await page.context().newPage();
  await socialMocks(tab, baseURL);
  await tab.goto("/");
  await tab.getByRole("button", { name: "More", exact: true }).tap();
  await tab.getByRole("button", { name: "Sign out" }).tap();
  await page.bringToFront();
  await expect(dialog).toHaveCount(0);
  await mia.getByRole("button", { name: "Guest notes" }).tap();
  await expect(input).toHaveValue("");
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain("Unsent");
  expect(state.comment).toBe("");
});

test("when the keyboard takes the entire screen, dismiss it and keep the draft", async ({ page, baseURL }) => {
  await socialMocks(page, baseURL);
  await page.setViewportSize({ width: 874, height: 293 });
  await page.goto("/?post=orbit-1");
  await page.getByRole("button", { name: "Guest notes" }).tap();
  const input = page.getByRole("textbox", { name: "Add a note" });
  await input.fill("Still editing");
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, "height", { configurable: true, value: 10 });
    viewport.dispatchEvent(new Event("resize"));
    Reflect.deleteProperty(viewport, "height");
    viewport.dispatchEvent(new Event("resize"));
  });
  await expect(input).not.toBeFocused();
  await expect(input).toHaveValue("Still editing");
  await expect(page.getByText("Rotate to portrait for more typing space.")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText("Rotate to portrait for more typing space.")).toHaveCount(0);
  await expect(input).toHaveValue("Still editing");
});

test("retrying a comment reuses its request ID until delivery is confirmed", async ({ page, baseURL }) => {
  await socialMocks(page, baseURL);
  const ids: string[] = [];
  await page.route("**/posts/post_record/comments", route => {
    if (route.request().method() === "POST") {
      ids.push(route.request().postDataJSON().requestId);
      if (ids.length === 1) return route.abort();
    }
    return route.fallback();
  });
  await login(page, "/");
  await page.getByRole("article", { name: "Post by The Trails" }).getByRole("button", { name: "Comments" }).tap();
  const dialog = page.getByRole("dialog");
  const input = dialog.getByRole("textbox");
  const send = dialog.getByRole("button", { name: "Post comment" });
  await input.fill("I love this trail.");
  await send.tap();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(input).toHaveValue("I love this trail.");
  await dialog.getByRole("button", { name: "Close" }).tap();
  await page.getByRole("article", { name: "Post by The Trails" }).getByRole("button", { name: "Comments" }).tap();
  await expect(input).toHaveValue("I love this trail.");
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain("I love this trail.");
  await send.tap();
  await expect(dialog.getByText("I love this trail.")).toBeVisible();
  expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
  expect(ids[1]).toBe(ids[0]);
  await input.fill("A second thought");
  await send.tap();
  await expect(dialog.getByText("A second thought")).toBeVisible();
  expect(ids[2]).not.toBe(ids[0]);
});

test("owners can report other people's replies but cannot report their own post or comments", async ({ page, baseURL }) => {
  const state = await socialMocks(page, baseURL);
  const owner = { ...viewer, ...post.profile };
  const path = "/profiles/trails/posts/post_record/";
  await page.route("**/me", route => route.fulfill({ headers: cors, json: { status: "ready", user: owner } }));
  await page.route("**/profiles/trails", route => route.fulfill({ headers: cors, json: {
    profile: { ...post.profile, userId: owner.userId, counts: { posts: 1, likes: "0" } },
  } }));
  await page.route("**/profiles/trails/posts", route => route.fulfill({ headers: cors, json: {
    posts: [{ ...post, thumbnail: post.media[0] }],
  } }));
  await page.route("**/posts/post_record/comments", route => route.fulfill({ headers: cors, json: {
    comments: [
      { commentId: "mine", username: owner.username, displayName: owner.displayName, body: "My reply" },
      { commentId: "other", username: "river", displayName: "River", body: "Reader reply" },
    ].map(reply => ({ ...reply, canDelete: true, createdAt: post.createdAt })),
    commentCount: 2,
  } }));
  const reports: unknown[] = [];
  await page.route("**/posts/post_record/comments/*/reports", route => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    reports.push({ path: new URL(request.url()).pathname, body: request.postDataJSON() });
    return route.fulfill({ headers: cors, status: 202, json: { received: true } });
  });
  await login(page, path);
  const actions = page.getByRole("group", { name: "Post actions" });
  const dialog = page.getByRole("dialog");
  await actions.getByRole("button", { name: "More options" }).tap();
  await expect(dialog.getByRole("textbox", { name: "Post link" })).toHaveValue(new URL(path, baseURL).href);
  await expect(dialog.getByRole("button", { name: "Copy post link" })).toBeEnabled();
  await expect(dialog.getByRole("link", { name: "Add creator to an orbit" })).toHaveAttribute("href", "/orbits/?add=trails");
  await expect(dialog.getByRole("link", { name: "View saved posts" })).toHaveAttribute("href", "/saved/");
  await expect(dialog.getByRole("button", { name: /report|mute/i })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close" }).tap();
  await actions.getByRole("button", { name: "Comments" }).tap();
  await expect(dialog.getByRole("button", { name: "Delete comment" })).toHaveCount(2);
  await expect(dialog.getByRole("button", { name: /Report comment/ })).toHaveCount(1);
  await dialog.getByRole("button", { name: "Report comment by @river" }).tap();
  await dialog.getByLabel("Spam or scams").check();
  await dialog.getByRole("button", { name: "Submit report" }).tap();
  await expect(dialog.getByText("Report received")).toBeVisible();
  expect(reports).toEqual([{ path: "/posts/post_record/comments/other/reports", body: { reason: "spam" } }]);
  expect(state.reported).toBe("");
});

test("a comment report targets only the selected reply and preserves an unsent draft", async ({ page, baseURL }) => {
  const state = await socialMocks(page, baseURL);
  const submissions: unknown[] = [];
  await page.route("**/posts/post_record/comments", route => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({ headers: cors, json: {
      comments: [{
        commentId: "c_other", body: "Comment to review", displayName: "River",
        username: "river", canDelete: false, createdAt: "2026-10-21T12:10:00Z",
      }], commentCount: 1,
    } });
  });
  await page.route("**/posts/post_record/comments/c_other/reports", route => {
    if (route.request().method() !== "POST") return route.fallback();
    submissions.push(route.request().postDataJSON());
    return route.fulfill({ status: 202, headers: cors, json: { received: true } });
  });
  await login(page, "/");
  await page.getByRole("article", { name: "Post by The Trails" }).getByRole("button", { name: "Comments" }).tap();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("My own thought");
  await expect(dialog.getByRole("button", { name: "Delete comment" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Report comment by @river" }).tap();
  await expect(dialog).toHaveAccessibleName("Report comment");
  await dialog.getByLabel("Harassment or hate").check();
  await dialog.getByRole("button", { name: "Submit report" }).tap();
  await expect(dialog.getByText("Report received")).toBeVisible();
  await expect(dialog.getByText(/already reported this comment/)).toBeVisible();
  await expect(dialog.getByRole("link", { name: "Safety and privacy" })).toHaveAttribute("href", "/help/?category=SAFETY");
  expect(submissions).toEqual([{ reason: "harassment" }]);
  expect(state.reported).toBe("");
  await dialog.getByRole("button", { name: "Back to comments" }).tap();
  await expect(dialog.getByRole("textbox")).toHaveValue("My own thought");
});

test("comments revalidate before composing or revealing previously accessible replies", async ({ page, baseURL }) => {
  await socialMocks(page, baseURL);
  await login(page, "/");
  const button = page.getByRole("article", { name: "Post by The Trails" }).getByRole("button", { name: "Comments" });
  const dialog = page.getByRole("dialog");
  let release!: () => void;
  const initial = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/posts/post_record/comments", async route => {
    if (route.request().method() === "GET") await initial;
    return route.fallback();
  });
  await button.tap();
  await expect(dialog.getByText("Loading comments…")).toBeVisible();
  await expect(dialog.getByRole("textbox")).toHaveCount(0);
  release();
  await dialog.getByRole("textbox").fill("Private discussion");
  await dialog.getByRole("button", { name: "Post comment" }).tap();
  await expect(dialog.getByText("Private discussion")).toBeVisible();
  await dialog.getByRole("textbox").fill("Discard after denial");
  await dialog.getByRole("button", { name: "Close" }).tap();
  const reopen = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/posts/post_record/comments", async route => {
    if (route.request().method() !== "GET") return route.fallback();
    await reopen;
    return route.fulfill({ headers: cors, status: 404, json: { message: "Post unavailable." } });
  }, { times: 1 });
  await button.tap();
  await expect(dialog.getByText("Loading comments…")).toBeVisible();
  await expect(dialog.getByText("Private discussion")).toHaveCount(0);
  release();
  await expect(dialog).toHaveCount(0);
  // The fresh detail permits this post again. Reopen the discussion
  // explicitly, without restoring the revoked draft.
  await button.tap();
  await expect(dialog.getByRole("textbox")).toHaveValue("");
});

test("denied comment delivery drops the draft and pending retry before access returns", async ({ page, baseURL }) => {
  await socialMocks(page, baseURL);
  await page.route("**/posts/post_record/comments", route => {
    if (route.request().method() !== "POST") return route.fallback();
    return route.fulfill({ status: 403, headers: cors, json: { message: "Access denied." } });
  });
  await login(page, "/");
  const open = page.getByRole("article", { name: "Post by The Trails" }).getByRole("button", { name: "Comments" });
  const dialog = page.getByRole("dialog");
  await open.tap();
  await dialog.getByRole("textbox").fill("Private draft");
  await dialog.getByRole("button", { name: "Post comment" }).tap();
  await expect(dialog.getByRole("alert")).toHaveText("Access denied.");
  await expect(dialog.getByRole("textbox")).toHaveValue("");
  await dialog.getByRole("button", { name: "Close" }).tap();
  await open.tap();
  await expect(dialog.getByRole("textbox")).toHaveValue("");
});

async function openMuted(page: Page) {
  await page.getByRole("button", { name: "More", exact: true }).tap();
  await page.getByRole("button", { name: "Muted creators" }).tap();
  return page.getByRole("dialog", { name: "Muted creators" });
}

test("a locked post hides stale social data and only offers share and options at every size", async ({ page, baseURL }) => {
  const state = await socialMocks(page, baseURL);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", { value: undefined });
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (url: string) => {
      document.documentElement.dataset.copiedPost = url;
    } } });
  });
  await page.route("**/feed", route => route.fulfill({ headers: cors, json: { posts: [{
    ...post, media: [], caption: "", visibility: "FOLLOWERS", locked: true,
    liked: true, saved: true, likeCount: 930, commentCount: 125,
  }] } }));
  await login(page, "/");
  const actions = page.getByRole("article", { name: "Post by The Trails" }).getByRole("group", { name: "Post actions" });
  const share = actions.getByRole("button", { name: "Share post" });
  const more = actions.getByRole("button", { name: "More options" });
  const hint = actions.getByText("Followers can like, reply and save");
  for (const [width, height] of [[390, 844], [320, 650], [568, 320], [874, 293], [768, 1024], [1280, 800]]) {
    await page.setViewportSize({ width, height });
    await expect(hint).toBeInViewport({ ratio: 1 });
    await expect(actions.getByRole("button")).toHaveCount(2);
    await expect(actions.locator("[aria-pressed]")).toHaveCount(0);
    await expect(actions).not.toContainText(/930|125/);
    for (const target of [share, more]) {
      await expect(target).toBeInViewport({ ratio: 1 });
      const box = (await target.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
  }
  await share.tap();
  await expect(page.locator("html")).toHaveAttribute("data-copied-post", new URL("/profiles/trails/posts/post_record/", baseURL).href);
  await expect(actions.getByRole("status")).toHaveText("Link copied");
  await more.tap();
  await expect(page.getByRole("button", { name: "Mute @trails" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Add creator to an orbit" })).toHaveAttribute("href", "/orbits/?add=trails");
  await expect(page.getByRole("button", { name: /^Report / })).toHaveCount(0);
  expect(state.socialRequests).toBe(0);
});

test("a preview retry and a subsequent full post report share a private confirmation", async ({ page, baseURL }) => {
  await socialMocks(page, baseURL);
  const submissions: unknown[] = [];
  let follows = false;
  const unlocked = { ...post, visibility: "FOLLOWERS", locked: false, publicPreview: "Public diary" };
  await page.route("**/feed", route => route.fulfill({ headers: cors, json: {
    posts: [follows ? unlocked : { ...unlocked, locked: true, caption: "", media: [] }],
  } }));
  await page.route("**/subscriptions/profile/p_creator", route => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    if (route.request().method() === "PUT") follows = true;
    return route.fulfill({ headers: cors, json: { subscribed: follows } });
  });
  await page.route("**/posts/post_record/reports", route => {
    if (route.request().method() !== "POST") return route.fallback();
    submissions.push(route.request().postDataJSON());
    if (submissions.length === 1) return route.fulfill({ headers: cors, status: 503, json: { message: "Retry submission" } });
    return route.fulfill({ headers: cors, status: 202, json: { received: true } });
  });
  await login(page, "/");
  const article = page.getByRole("article", { name: "Post by The Trails" });
  const dialog = page.getByRole("dialog");
  const more = article.getByRole("button", { name: "More options" });
  const submit = dialog.getByRole("button", { name: "Submit report" });
  await more.tap();
  await dialog.getByRole("button", { name: "Report preview" }).tap();
  await dialog.getByLabel("Spam or scams").check();
  await submit.tap();
  await expect(dialog.getByRole("alert")).toHaveText("Retry submission");
  await expect(dialog.getByText("Report received")).toHaveCount(0);
  await submit.tap();
  const receipt = dialog.getByRole("status");
  await expect(receipt).toContainText("already reported this post or its preview");
  const confirmation = await receipt.innerText();
  await dialog.getByRole("button", { name: "Close" }).tap();
  await article.getByRole("button", { name: "Follow", exact: true }).tap();
  await expect(article).toContainText(post.caption);
  await expect(article.getByText("Followers can like, reply and save")).toHaveCount(0);
  for (const name of ["Comments", "Like post", "Save post"]) {
    await expect(article.getByRole("button", { name })).toBeEnabled();
  }
  await more.tap();
  await dialog.getByRole("button", { name: "Report post" }).tap();
  await dialog.getByLabel("Copyright or privacy concerns").check();
  await submit.tap();
  await expect(receipt).toHaveText(confirmation, { useInnerText: true });
  const safety = receipt.getByRole("link", { name: "Safety and privacy" });
  await expect(safety).toBeInViewport({ ratio: 1 });
  await expect(safety).toHaveAttribute("href", "/help/?category=SAFETY");
  expect(submissions).toEqual([
    { target: "preview", reason: "spam" }, { target: "preview", reason: "spam" },
    { target: "post", reason: "rights" },
  ]);
});

for (const visibility of ["FOLLOWERS", "MEMBERS"]) {
  test(`a locked ${visibility} preview can be reported without unlocking any private actions`, async ({ page, baseURL }) => {
    const state = await socialMocks(page, baseURL);
    const preview = "Public line for review";
    await page.route("**/feed", route => route.fulfill({ headers: cors, json: { posts: [{
      ...post, saved: undefined, media: [], publicPreview: preview, visibility, locked: true,
    }] } }));
    await login(page, "/");
    const article = page.getByRole("article", { name: "Post by The Trails" });
    const dialog = page.getByRole("dialog");
    await expect(article.getByText(preview)).toBeVisible();
    await expect(article).not.toContainText(post.caption);
    const actions = article.getByRole("group", { name: "Post actions" });
    await expect(actions).toContainText((visibility === "MEMBERS" ? "Members" : "Followers") + " can like, reply and save");
    await expect(actions.getByRole("button")).toHaveCount(2);
    await expect(actions.getByRole("button", { name: "Share post" })).toBeVisible();
    await expect(actions.getByRole("button", { name: /Comments|like post|saved|save post/i })).toHaveCount(0);
    expect(state.socialRequests).toBe(0);
    await article.getByRole("button", { name: "More options" }).tap();
    await expect(article.getByRole("status")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Report preview" }).tap();
    await expect(dialog).toHaveAccessibleName("Report preview");
    await dialog.getByLabel("Unsafe or inappropriate content").check();
    const submission = page.waitForRequest(req => req.url().endsWith("/posts/post_record/reports") && req.method() === "POST");
    await dialog.getByRole("button", { name: "Submit report" }).tap();
    expect((await submission).postDataJSON()).toEqual({ reason: "unsafe", target: "preview" });
    await expect(dialog.getByText("Report received")).toBeVisible();
    expect(state.socialRequests).toBe(1);
    expect(state.reported).toBe("unsafe");
  });
}

test("muting hides a creator in both home feeds and preserves deliberate visits and follows", async ({ page, baseURL }) => {
  const state = await socialMocks(page, baseURL);
  await page.goto("/");
  const mia = page.getByRole("article", { name: "Post by Mia Reyes" });
  await mia.getByRole("button", { name: "Follow", exact: true }).tap();
  await mia.getByRole("button", { name: "More options" }).tap();
  await page.getByRole("button", { name: /Mute @miareyes/ }).tap();
  await expect(page.getByRole("article", { name: "Post by Nia James" })).toBeInViewport({ ratio: .98 });
  await page.reload();
  await expect(page.getByRole("article", { name: "Post by Nia James" })).toBeVisible();
  await page.getByRole("link", { name: "Following", exact: true }).tap();
  await expect(page.getByText(/These posts are muted/)).toBeVisible();
  await page.goto("/?post=orbit-1");
  await expect(mia.getByRole("button", { name: "Following" })).toHaveAttribute("aria-pressed", "true");
  await page.goto("/?orbit=sunset");
  await expect(mia).toBeVisible();
  const dialog = await openMuted(page);
  await dialog.getByRole("button", { name: "Unmute @miareyes" }).tap();
  await expect(dialog.getByText("No muted creators")).toBeVisible();
  await dialog.getByRole("button", { name: "Close muted creators" }).tap();
  await page.goto("/?tab=following");
  await expect(mia).toBeVisible();
  expect(state.socialRequests).toBe(0);
});

test("muting an account post is isolated from the guest list and makes no report", async ({ page, baseURL }) => {
  const state = await socialMocks(page, baseURL);
  await login(page, "/");
  const trails = page.getByRole("article", { name: "Post by The Trails" });
  await trails.getByRole("button", { name: "More options" }).tap();
  await page.getByRole("button", { name: /Mute @trails/ }).tap();
  await expect(page.getByRole("article", { name: "Post by Mia Reyes" })).toBeVisible();
  const dialog = await openMuted(page);
  await expect(dialog.getByRole("button", { name: "Unmute @trails" })).toBeVisible();
  await dialog.getByRole("button", { name: "More on Orbit" }).tap();
  await page.getByRole("button", { name: "Sign out" }).tap();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect((await openMuted(page)).getByText("No muted creators")).toBeVisible();
  expect(state.reported).toBe("");
});
