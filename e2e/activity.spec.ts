import { expect, test, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";
import type { ActivityEvent, ModerationEvent } from "../apps/web/src/features/activity/activity-api";

test.use({ timezoneId: "UTC", viewport: { width: 390, height: 844 } });

function activity(index: number, kind: "FOLLOW" | "LIKE" | "COMMENT", daysAgo = 0) {
  const names = ["Noah Cruz", "Mia Reyes", "Ren Aoki", "Ari Drew", "Sofia Rossi"];
  const displayName = names[index];
  const created = new Date();
  created.setUTCDate(created.getUTCDate() - daysAgo);
  created.setUTCHours(16 - index, 25);
  return {
    id: `0193ee1b-036f-7f97-895f-6d1279c1753${9 - index}`,
    kind,
    actor: {
      username: displayName.toLowerCase().replace(" ", ""),
      displayName,
      profileId: `p${index}`,
      image: index === 3 ? undefined : { url: `/editorial/avatar-${index + 1}.webp` },
    },
    postId: kind === "FOLLOW" ? undefined : `post-${index}`,
    createdAt: created.toISOString(),
    read: index > 2,
  };
}

function notice(action: ModerationEvent["action"]): ModerationEvent {
  const suffix = { "hide-post": "a", "restore-post": "8", "remove-comment": "4", "clear-preview": "3" }[action];
  return {
    id: `0193ee1b-036f-7f97-895f-6d1279c1753${suffix}`,
    caseId: `0193eeda-036f-7048-82ab-4f927c129ab${suffix}`,
    kind: "MODERATION",
    action,
    rationale: action === "restore-post" ? "appeal" : "rights",
    postId: `0193eb78-1175-7953-859c-57312804213${suffix}`,
    commentId: action === "remove-comment" ? "0193eb89-45fb-7953-859c-57312804213c" : undefined,
    sourceCaseId: action === "restore-post" ? "0193ec00-4abe-7f88-a1c2-123456abcdef" : undefined,
    createdAt: activity(0, "LIKE", action === "hide-post" ? 0 : 1).createdAt,
    read: action !== "hide-post",
  };
}

async function mockServices(page: Page, baseURL: string | undefined) {
  const origin = new URL(baseURL!).origin;
  const state = {
    events: [activity(1, "FOLLOW"), activity(2, "COMMENT"), activity(3, "LIKE", 1)] as ActivityEvent[],
    older: [activity(4, "COMMENT", 1)] as ActivityEvent[],
    cursors: [] as (string | null)[],
    notices: [] as (string | null)[],
    deny: "" as "" | "GET" | "PUT",
    marks: [] as unknown[],
    throughId: "",
    readFailure: false,
    getFailure: false,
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
    if (!request.headers().authorization?.startsWith("Bearer ")) return send({}, 401);
    if (url.pathname === "/me") return send({ status: "ready", user: viewer });
    if (url.pathname === "/me/support" && request.method() === "GET") return send({ cases: [] });
    if (url.pathname === "/me/activity" && request.method() === "GET") {
      const cursor = url.searchParams.get("cursor");
      state.cursors.push(cursor);
      state.notices.push(url.searchParams.get("notices"));
      if (state.deny === "GET") return send({}, 403);
      if (state.getFailure) return send({}, 500);
      const events = (cursor ? state.older : state.events).map(event => ({
        ...event, read: event.read || event.id <= state.throughId,
      }));
      return send({ events, nextCursor: !cursor && state.older.length ? "older" : undefined });
    }
    if (url.pathname === "/me/activity/read" && request.method() === "PUT") {
      const payload = request.postDataJSON();
      state.marks.push(payload);
      if (state.deny === "PUT") return send({}, 401);
      if (state.readFailure) return send({}, 404);
      state.throughId = payload.throughId;
      return send({ throughId: state.throughId });
    }
    return route.abort();
  });
  return state;
}

test("guests see a return link without fetching private activity", async ({ page, baseURL }) => {
  const api = await mockServices(page, baseURL);
  await page.goto("/activity/");
  await expect(page.getByRole("main").getByRole("link", { name: "Sign in" }))
    .toHaveAttribute("href", "/auth/?next=%2Factivity%2F");
  expect(api.cursors).toEqual([]);
  expect(api.marks).toEqual([]);
});

test("activity groups by local day and links actors and posts to the right profiles", async ({ page, baseURL }) => {
  const api = await mockServices(page, baseURL);
  await login(page, "/activity/");
  const today = page.getByRole("region", { name: "Today" });
  const yesterday = page.getByRole("region", { name: "Yesterday" });
  await expect(today.getByRole("listitem")).toHaveCount(2);
  await expect(today.getByRole("link", { name: /Mia Reyes started following/ }))
    .toHaveAttribute("href", "/profiles/miareyes/");
  await expect(today.getByRole("link", { name: "View post commented on by @renaoki" }))
    .toHaveAttribute("href", "/profiles/tester/posts/post-2/");
  await expect(yesterday.getByRole("link", { name: "View post liked by @aridrew" }))
    .toHaveAttribute("href", "/profiles/tester/posts/post-3/");
  await expect(page.getByRole("img", { name: "Unread" })).toHaveCount(2);
  await page.getByRole("button", { name: "Comments" }).click();
  await expect(page.getByRole("listitem")).toHaveCount(1);
  await page.getByRole("button", { name: "Load older activity" }).click();
  await expect(page.getByRole("listitem")).toHaveCount(2);
  await page.getByRole("button", { name: "All", exact: true }).click();
  await expect(yesterday.getByRole("listitem")).toHaveCount(2);
  expect(api.cursors.at(-1)).toBe("older");
  expect(api.marks).toEqual([]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByText("Showing activity from the last 60 days.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Load older activity" })).toHaveCount(0);
});

test("mark all read uses the latest visible watermark and refresh requests only one page", async ({ page, baseURL }) => {
  const api = await mockServices(page, baseURL);
  await login(page, "/activity/");
  await page.getByRole("button", { name: "Load older activity" }).click();
  const unread = page.getByRole("button", { name: "Unread" });
  await unread.click();
  await expect(page.getByRole("listitem")).toHaveCount(2);
  const mark = page.getByRole("button", { name: "Mark all as read" });
  api.readFailure = true;
  await mark.click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("activity has changed");
  await expect(page.getByRole("img", { name: "Unread" })).toHaveCount(2);
  api.readFailure = false;
  const first = api.events[0].id;
  api.events.unshift(activity(0, "LIKE"));
  await mark.click();
  await expect(page.getByText("You’re all caught up.")).toBeVisible();
  expect(api.marks).toEqual([{ throughId: first }, { throughId: first }]);
  const before = api.cursors.length;
  await page.getByRole("button", { name: "Refresh activity" }).click();
  await expect(page.getByText("Noah Cruz")).toBeVisible();
  await expect(page.getByRole("img", { name: "Unread" })).toHaveCount(1);
  expect(api.cursors.slice(before)).toEqual([null]);
});

test("withdrawn events, empty history and API errors offer explicit next steps", async ({ page, baseURL }) => {
  const api = await mockServices(page, baseURL);
  api.events = [];
  await login(page, "/activity/");
  const load = page.getByRole("button", { name: "Load older activity" });
  await expect(load).toBeVisible();
  expect(api.cursors).not.toContain("older");
  api.getFailure = true;
  await load.click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Couldn’t load older activity");
  api.getFailure = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("Sofia Rossi")).toBeVisible();
  api.older = [];
  await page.getByRole("button", { name: "Refresh activity" }).click();
  await expect(page.getByRole("heading", { name: "No activity yet" })).toBeVisible();
  await expect(page.getByRole("main").getByRole("link", { name: "Create post" }))
    .toHaveAttribute("href", "/me/?create=1");
});

test("signing out clears the private inbox on a shared device", async ({ page, baseURL }) => {
  const api = await mockServices(page, baseURL);
  const hidden = notice("hide-post");
  api.events.unshift(hidden);
  await login(page, "/activity/");
  await expect(page.getByText("Mia Reyes")).toBeVisible();
  await page.getByText("Case details").click();
  await expect(page.getByText(hidden.caseId)).toBeVisible();
  const loaded = api.cursors.length;
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/");
  await page.goBack();
  await expect(page).toHaveURL("/activity/");
  const inbox = page.getByRole("main");
  await expect(inbox.getByRole("link", { name: "Sign in" })).toBeVisible();
  await expect(inbox.getByText("Mia Reyes")).toHaveCount(0);
  await expect(inbox.getByText(hidden.caseId)).toHaveCount(0);
  expect(api.cursors.length).toBe(loaded);
});

test("private notices paginate with social activity and use a separate read watermark and appeal reference",
  async ({ page, baseURL }) => {
    const api = await mockServices(page, baseURL);
    const hidden = notice("hide-post");
    api.events.unshift(hidden);
    api.older.push(notice("remove-comment"), notice("clear-preview"));
    const copies: string[] = [];
    await page.exposeFunction("recordCopy", (text: string) => copies.push(text));
    await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
      value: { writeText: Reflect.get(window, "recordCopy") },
    }));
    await login(page, "/activity/");
    const card = page.getByRole("article").filter({ hasText: "Post hidden" });
    await expect(card.getByText("Rights violation")).toBeVisible();
    await expect(card.getByText(hidden.caseId)).not.toBeVisible();
    await expect(card.getByRole("img", { name: "Unread" })).toBeVisible();
    await expect(page.getByText("Mia Reyes")).toBeVisible();
    await page.getByRole("button", { name: "Notices" }).click();
    await expect(page.getByText("Mia Reyes")).toHaveCount(0);
    await page.getByRole("button", { name: "Load older activity" }).click();
    await expect(page.getByRole("heading", { name: "Comment removed" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Preview cleared" })).toBeVisible();
    expect(api.cursors).toEqual([null, "older"]);
    expect(api.notices).toEqual(["1", "1"]);
    await page.getByRole("button", { name: "Mark all as read" }).click();
    await expect(card.getByRole("img", { name: "Unread" })).toHaveCount(0);
    expect(api.marks).toEqual([{ throughId: hidden.id }]);
    await card.getByText("Case details").click();
    await expect(card.getByText(hidden.postId)).toBeVisible();
    await expect(card.getByText(hidden.caseId)).toBeVisible();
    await card.getByRole("button", { name: "Copy case ID" }).click();
    await expect(card.getByText("Case ID copied")).toBeVisible();
    expect(copies).toEqual([hidden.caseId]);
    const appeal = card.getByRole("link", { name: "Appeal decision" });
    await expect(appeal).toHaveAttribute("href", "/help/?category=APPEAL");
    const destinations = await page.evaluate(() => JSON.stringify([
      location.href, localStorage, sessionStorage, Array.from(document.links, link => link.href),
    ]));
    for (const id of [hidden.caseId, hidden.id, hidden.postId]) expect(destinations).not.toContain(id);
    await appeal.click();
    await expect(page).toHaveURL("/help/?category=APPEAL");
    await expect(page.getByRole("textbox")).toHaveValue("");
  });

test("restorations link the original decision and blocked clipboard access offers manual copying", async ({ page, baseURL }) => {
  const api = await mockServices(page, baseURL);
  const restored = notice("restore-post");
  const comment = notice("remove-comment");
  api.events = [restored, comment];
  api.older = [];
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  await page.setViewportSize({ width: 320, height: 640 });
  await login(page, "/activity/");
  await expect(page.getByRole("button", { name: "Comments" })).toBeInViewport({ ratio: 1 });
  const restoredCard = page.getByRole("article").filter({ hasText: "Post restored" });
  await expect(restoredCard.getByText("Appeal accepted")).toBeVisible();
  await expect(restoredCard.getByRole("link")).toHaveCount(0);
  await restoredCard.getByText("Case details").click();
  await expect(restoredCard.getByText(restored.sourceCaseId!)).toBeVisible();
  await page.getByRole("button", { name: "Copy case ID" }).click();
  await expect(page.getByText(/copy it manually/)).toBeVisible();
  await expect(page.getByText(comment.caseId)).toBeVisible();
  await expect(page.getByText(comment.commentId!)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  expect(api.marks).toEqual([]);
});

for (const denied of ["GET", "PUT"] as const) {
  test(`a denied ${denied} removes private notices and requests sign-in`, async ({ page, baseURL }) => {
    const api = await mockServices(page, baseURL);
    const hidden = notice("hide-post");
    api.events = [hidden];
    await login(page, "/activity/");
    await page.getByText("Case details").click();
    await expect(page.getByText(hidden.caseId)).toBeVisible();
    api.deny = denied;
    await page.getByRole("button", { name: denied === "GET" ? "Refresh activity" : "Mark all as read" }).click();
    await expect(page.getByText(/verify access to your activity/)).toBeVisible();
    await expect(page.getByText(hidden.caseId)).toHaveCount(0);
    await expect(page.getByText("Post hidden")).toHaveCount(0);
    await page.getByRole("button", { name: "Sign out and sign in again" }).click();
    await expect(page).toHaveURL("/auth/?next=%2Factivity%2F");
  });
}

test("a late read confirmation cannot mark a new sign-in’s notices as read", async ({ page, baseURL }) => {
  const api = await mockServices(page, baseURL);
  const hidden = notice("hide-post");
  api.events = [hidden];
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/me/activity/read", async route => {
    if (route.request().method() !== "PUT") return route.fallback();
    await pending;
    await route.fulfill({ headers: cors, json: { throughId: hidden.id } });
  });
  await login(page, "/activity/");
  const started = page.waitForRequest(request => request.method() === "PUT" && request.url().endsWith("/me/activity/read"));
  await page.getByRole("button", { name: "Mark all as read" }).click();
  const request = await started;
  const more = page.getByRole("button", { name: "More", exact: true });
  await more.click();
  await page.getByRole("dialog").getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/");
  // Keep the same browser document and return to the same account.
  await more.click();
  await page.getByRole("dialog").getByRole("link", { name: "Activity" }).click();
  await page.getByRole("main").getByRole("link", { name: "Sign in" }).click();
  await page.getByLabel("Email address").fill(viewer.email);
  await page.getByLabel("Password", { exact: true }).fill("example-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const unread = page.getByRole("img", { name: "Unread" });
  await expect(unread).toBeVisible();
  release();
  await (await request.response())?.finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(unread).toBeVisible();
});
