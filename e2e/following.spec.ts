import { expect, test } from "@playwright/test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test("Following pauses on empty pages and rotates without replaying cursors", async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const reads: string[] = [];
  const positions: Record<string, { nextGroup?: string; moreHere?: string }> = {
    "": { nextGroup: "b", moreHere: "a2" },
    b: { nextGroup: "c", moreHere: "b2" },
    c: {},
    a2: { moreHere: "a3" },
    b2: { moreHere: "b2" },
    a3: { nextGroup: "b", moreHere: "a2" },
  };
  const post = {
    postId: "p1", profileId: "artist", visibility: "PUBLIC", caption: "From the archive",
    likeCount: 0, liked: false, saved: false, mediaCount: 1, status: "READY",
    createdAt: "2026-12-01T00:00:00Z", locked: false,
    profile: { profileId: "artist", username: "artist", displayName: "Lena" },
    media: [{ type: "IMAGE", url: origin + "/editorial/05.webp", mediaId: "m1", position: 0 }],
  };
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    if (["identitytoolkit.googleapis.com", "securetoken.googleapis.com"].includes(url.hostname)) {
      return mockIdentity(route);
    }
    const send = (json: unknown) => route.fulfill({ headers: cors, json });
    if (request.method() === "OPTIONS") return send({});
    if (url.pathname === "/me") return send({ status: "ready", user: viewer });
    if (url.pathname === "/subscriptions/profile/artist") return send({ subscribed: true });
    if (url.pathname === "/feed" && url.searchParams.get("following") === "true") {
      const cursor = url.searchParams.get("cursor") ?? "";
      reads.push(cursor);
      return send({
        followingPage: positions[cursor], nextCursor: "old-order", posts: cursor === "a3" ? [post] : [],
      });
    }
    return route.abort();
  });
  await login(page, "/?tab=following");
  const more = page.getByRole("button", { name: "Load more posts" });
  const order = ["", "b", "c", "a2", "b2", "a3"];
  for (let i = 1; i < order.length; i++) {
    await expect.poll(() => reads.slice()).toEqual(order.slice(0, i));
    await expect(more).toBeEnabled();
    await more.tap();
  }
  await expect(page.getByRole("article")).toContainText(post.caption);
  await expect(more).toHaveCount(0);
  expect(reads).toEqual(order);
});
