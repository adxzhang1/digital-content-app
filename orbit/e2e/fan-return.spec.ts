import { expect, test, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });

const creator = {
  username: "mira", profileId: "creator", displayName: "Mira Cruz",
  counts: { posts: 2, likes: "0" },
};
const permalink = "/profiles/mira/posts/selected/";

async function openSecondPost(
  page: Page, baseURL: string, visibility: "PUBLIC" | "FOLLOWERS" | "MEMBERS", billingEnabled = true,
) {
  const origin = new URL(baseURL).origin;
  const writes: string[] = [];
  const media = {
    mediaId: "photo", type: "IMAGE", position: 0,
    url: origin + "/editorial/02.webp?Expires=" + (Math.floor(Date.now() / 1000) + 3600),
  };
  const first = {
    profile: creator, profileId: creator.profileId, postId: "first", visibility: "PUBLIC",
    createdAt: "2026-06-20T16:42:00Z", caption: "Opening shot", status: "READY",
    likeCount: 0, liked: false, saved: false, locked: false, mediaCount: 1, media: [media], thumbnail: media,
  };
  const locked = visibility !== "PUBLIC";
  const plan = billingEnabled ? { amountCents: 500, mode: "test", currency: "usd" } : null;
  const offer = {
    enabled: billingEnabled, available: billingEnabled, mode: billingEnabled ? "test" : null,
    amountCents: 500, currency: "usd", membership: null as null | { active: boolean; status: string },
  };
  const selected = {
    ...first, postId: "selected", visibility, locked, caption: locked ? "" : "Second shot",
    publicPreview: visibility === "MEMBERS" ? "Members’ edition · Pigment notes and a full brush guide." : undefined,
    membershipPlan: visibility === "MEMBERS" ? plan : undefined,
    media: locked ? [] : [media], thumbnail: locked ? null : media,
  };
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    if (["identitytoolkit.googleapis.com", "securetoken.googleapis.com"].includes(url.hostname)) {
      return mockIdentity(route);
    }
    const send = (json: unknown, status = 200) => route.fulfill({ headers: cors, json, status });
    if (request.method() === "OPTIONS") return send({});
    if (request.method() !== "GET") {
      writes.push(request.method() + " " + url.pathname);
      return route.abort();
    }
    switch (url.pathname) {
      case "/me": return send({ status: "ready", user: viewer });
      case "/profiles/mira": return send({ profile: creator });
      case "/subscriptions/profile/creator": return send({ subscribed: false });
      case "/billing/creators/creator": return send(offer);
      case "/public/profiles/mira/posts":
      case "/profiles/mira/posts":
      case "/discover":
      case "/feed": return send({ posts: [first, selected] });
      case "/profiles/mira/posts/first": return send({ post: first });
      case "/profiles/mira/posts/selected": return locked
        ? send({ code: "POST_LOCKED", profileId: creator.profileId, visibility,
          membershipPlan: selected.membershipPlan, publicPreview: selected.publicPreview }, 403)
        : send({ post: selected });
      default: return route.abort();
    }
  });
  await page.goto("/");
  const article = page.getByRole("article");
  await expect(article).toContainText(first.caption);
  await page.getByRole("button", { name: "Next post" }).tap();
  await expect(article).not.toContainText(first.caption);
  return { article, writes, offer };
}

async function completeSignIn(page: Page, destination: string) {
  await expect(page).toHaveURL("/auth/?next=" + encodeURIComponent(destination));
  await page.getByLabel("Email address").fill(viewer.email);
  await page.getByLabel("Password", { exact: true }).fill("example-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).tap();
  await expect(page).toHaveURL(destination);
}

for (const visibility of ["MEMBERS", "FOLLOWERS"] as const) {
  test(`Spotlight returns to the selected ${visibility} lock after sign-in without joining`, async ({ page, baseURL }) => {
    const { article, writes } = await openSecondPost(page, baseURL!, visibility);
    const members = visibility === "MEMBERS";
    const hint = (members ? "Members" : "Followers") + " can like, reply and save";
    await expect(article.getByRole("group", { name: "Post actions" })).toContainText(hint);
    if (members) await expect(article).toContainText("Test mode · $5 USD per month before tax.");
    await article.getByRole("button", { name: members ? "Sign in to join" : "Follow", exact: true }).tap();
    await completeSignIn(page, permalink);
    await expect(page.getByRole("heading", { name: members ? "Members only" : "Followers only" })).toBeVisible();
    await expect(page.getByRole("button", { name: members ? /Join · \$5\/mo/ : /^Follow$/ })).toBeVisible();
    const actions = page.getByRole("group", { name: "Post actions" });
    for (const [width, height] of [[390, 844], [568, 320], [874, 293], [1280, 800]]) {
      await page.setViewportSize({ width, height });
      await expect(actions.getByText(hint)).toBeInViewport({ ratio: 1 });
      expect((await actions.getByText(hint).boundingBox())!.height).toBeLessThanOrEqual(34);
      await expect(actions.getByRole("button")).toHaveCount(2);
      for (const name of ["Share post", "More options"]) {
        const target = actions.getByRole("button", { name });
        await expect(target).toBeInViewport({ ratio: 1 });
        const box = (await target.boundingBox())!;
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
      }
    }
    await actions.getByRole("button", { name: "More options" }).tap();
    await expect(page.getByRole("button", { name: "Mute @mira" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Add creator to an orbit" })).toHaveAttribute("href", "/orbits/?add=mira");
    expect(writes).toEqual([]);
  });
}

test("disabled billing does not invite a guest to join from a post or profile", async ({ page, baseURL }) => {
  const { article, writes } = await openSecondPost(page, baseURL!, "MEMBERS", false);
  await expect(article).toContainText("Paid memberships aren’t available");
  await expect(article.getByRole("button", { name: "Sign in to join" })).toHaveCount(0);
  await article.getByRole("link", { name: "View creator" }).tap();
  await expect(page.getByRole("heading", { name: "Mira Cruz" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in to join" })).toHaveCount(0);
  await page.goto(permalink);
  await expect(page.getByText(/Paid memberships aren’t available/)).toBeVisible();
  await expect(page.getByRole("link", { name: "View creator" })).toHaveAttribute("href", "/profiles/mira/");
  expect(writes).toEqual([]);
});

test("unavailable member locks link signed-in readers to the creator without offering a free unlock", async ({ page, baseURL }) => {
  const { article, writes, offer } = await openSecondPost(page, baseURL!, "MEMBERS", false);
  await login(page, "/");
  await expect(article).toContainText("Opening shot");
  await page.getByRole("button", { name: "Next post" }).tap();
  for (const path of ["/", permalink]) {
    if (path === permalink) await page.goto(path);
    const link = page.getByRole("link", { name: "View creator" });
    const message = page.getByText("Memberships aren’t available right now.", { exact: true });
    await expect(message).toBeVisible();
    await expect(link).toHaveAttribute("href", "/profiles/mira/");
    await expect(page.getByRole("button", { name: /^Follow$|^Join/ })).toHaveCount(0);
    for (const [width, height] of [[320, 568], [568, 320], [874, 293], [390, 690]]) {
      await page.setViewportSize({ width, height });
      await expect(message).toBeInViewport({ ratio: 1 });
      await expect(link).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await link.tap();
    await expect(page.getByRole("heading", { name: creator.displayName })).toBeVisible();
  }
  offer.enabled = true;
  offer.membership = { active: false, status: "past_due" };
  await page.goto(permalink);
  await expect(page.getByRole("link", { name: "Manage membership" })).toHaveAttribute("href", "/me/subscriptions/");
  expect(writes).toEqual([]);
});

test("public reactions target the selected post, while Follow returns to the creator’s follow button", async ({ page, baseURL }) => {
  const { article, writes } = await openSecondPost(page, baseURL!, "PUBLIC");
  const dialog = page.getByRole("dialog");
  for (const name of ["Like post", "Save post", "Comments"]) {
    await article.getByRole("button", { name }).tap();
    await expect(dialog.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/auth/?next=" + encodeURIComponent(permalink));
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
  }
  await article.getByRole("button", { name: "Follow", exact: true }).tap();
  await completeSignIn(page, "/profiles/mira/");
  await expect(page.getByRole("button", { name: "Follow", exact: true })).toBeVisible();
  expect(writes).toEqual([]);
});
