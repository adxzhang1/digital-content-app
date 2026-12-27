import { expect, test, type Page } from "@playwright/test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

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

async function mockServices(page: Page, baseURL: string | undefined) {
  const origin = new URL(baseURL!).origin;
  const state = {
    events: [activity(1, "FOLLOW"), activity(2, "COMMENT"), activity(3, "LIKE", 1)],
    older: [activity(4, "COMMENT", 1)],
    cursors: [] as (string | null)[],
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
    if (url.pathname === "/me/activity" && request.method() === "GET") {
      const cursor = url.searchParams.get("cursor");
      state.cursors.push(cursor);
      if (state.getFailure) return send({}, 500);
      const events = (cursor ? state.older : state.events).map(event => ({
        ...event, read: event.read || event.id <= state.throughId,
      }));
      return send({ events, nextCursor: !cursor && state.older.length ? "older" : undefined });
    }
    if (url.pathname === "/me/activity/read" && request.method() === "PUT") {
      const payload = request.postDataJSON();
      state.marks.push(payload);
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
  await login(page, "/activity/");
  await expect(page.getByText("Mia Reyes")).toBeVisible();
  const loaded = api.cursors.length;
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/");
  await page.goBack();
  await expect(page).toHaveURL("/activity/");
  const inbox = page.getByRole("main");
  await expect(inbox.getByRole("link", { name: "Sign in" })).toBeVisible();
  await expect(inbox.getByText("Mia Reyes")).toHaveCount(0);
  expect(api.cursors.length).toBe(loaded);
});
