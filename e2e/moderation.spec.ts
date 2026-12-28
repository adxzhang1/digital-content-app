import axe from "axe-core";
import { expect, test, type Locator, type Page } from "./local-test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";
import type {
  Action, Decision, Rationale, Report, Review, ReviewSource,
} from "../apps/web/src/features/moderation/types";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: "block" });

type Read = ReviewSource & { includeMedia?: true };
type Write = { reviewToken: string; action: Action; rationale: Rationale; confirm: true };

const caption = "A restricted caption for review";
const comment = "A comment in the private review";
const preview = "Public description of the collection";
const reportedAt = "2026-06-22T12:34:56.000Z";
const reports: Report[] = [
  { target: "post", postId: "one", reportToken: "post-token", reason: "unsafe", reportedAt },
  { target: "preview", postId: "two", reportToken: "preview-token", reason: "rights", reportedAt },
  { target: "comment", postId: "three", commentId: "reply", reportToken: "comment-token", reason: "harassment", reportedAt },
];

async function services(page: Page, baseURL: string, reportsReady?: Promise<void>) {
  const origin = new URL(baseURL).origin;
  const state = {
    canModerate: true,
    reports: [...reports],
    history: [] as Decision[],
    queries: [] as Record<string, string>[],
    reviews: [] as Read[],
    lookups: [] as string[],
    writes: [] as Write[],
    photos: [] as string[],
    requests: 0,
    pageSize: 10,
    loseResponse: false,
    stale: false,
  };
  const cases = new Map<string, Review>();
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) {
      if (url.searchParams.has("review-photo")) state.photos.push(url.pathname);
      return route.continue();
    }
    const send = (json: unknown, status = 200) => route.fulfill({ status, json, headers: cors });
    const method = request.method();
    if (method === "OPTIONS") return send({});
    if (["identitytoolkit.googleapis.com", "securetoken.googleapis.com"].includes(url.hostname)) {
      return mockIdentity(route);
    }
    if (url.pathname === "/me") return send({ status: "ready", user: { ...viewer, canModerate: state.canModerate } });
    if (url.pathname === "/discover" || url.pathname === "/feed") return send({ posts: [] });
    if (!url.pathname.startsWith("/moderation/")) return route.fallback();
    state.requests++;
    if (!request.headers().authorization?.startsWith("Bearer ")) return send({}, 401);
    if (!state.canModerate) return send({ code: "MODERATOR_REQUIRED", message: "Moderator access is required." }, 403);
    const stale = () => send({
      code: "STALE_REVIEW", message: "The review changed or expired. Refresh the queue before continuing.",
    }, 409);

    if (url.pathname === "/moderation/reports" && method === "GET") {
      const query = Object.fromEntries(url.searchParams);
      state.queries.push(query);
      await reportsReady;
      // The API filters after its bounded DynamoDB query. An empty page
      // can still point to a later match.
      const start = query.cursor === "next-page" ? state.pageSize : 0;
      const batch = state.reports.slice(start, start + state.pageSize);
      return send({
        reports: batch.filter(report =>
          (!query.target || query.target === report.target) && (!query.reason || query.reason === report.reason)),
        nextCursor: state.reports.length > start + state.pageSize ? "next-page" : undefined,
      });
    }
    if (url.pathname === "/moderation/review" && method === "POST") {
      const { lookupCaseId } = request.postDataJSON();
      if (lookupCaseId) {
        state.lookups.push(lookupCaseId);
        return send({ decisions: state.history.filter(row => row.caseId === lookupCaseId) });
      }
      const source: Read = request.postDataJSON();
      state.reviews.push(source);
      const hidden = "caseId" in source;
      const report = hidden
        ? state.history.find(item => item.caseId === source.caseId)
        : state.reports.find(item => item.reportToken === source.reportToken);
      if (!report || ("unavailable" in report && report.unavailable)) return stale();
      const { target, postId, commentId, reportedAt, reason } = report;
      const review: Review = {
        target, postId, commentId, reportedAt, reason,
        reviewToken: "review-" + state.reviews.length,
        status: hidden ? "HIDDEN" : "READY",
        author: "river", canShowMedia: target === "post",
        actions: hidden ? ["restore-post"] : ["resolve",
          target === "post" ? "hide-post" : target === "preview" ? "clear-preview" : "remove-comment"],
        ...(target === "comment" ? { comment } : { visibility: "MEMBERS", publicPreview: preview }),
        ...(target === "post" && { caption }),
      };
      if (source.includeMedia && review.canShowMedia) {
        review.media = [1, 2].map(n => ({ type: "IMAGE", url: origin + "/editorial/0" + n + ".webp?review-photo=1" }));
      }
      cases.set(review.reviewToken, review);
      return send(review);
    }
    if (url.pathname !== "/moderation/decisions") return route.fallback();
    if (method === "GET") return send({ decisions: state.history });
    if (method !== "POST") return route.fallback();
    const input: Write = request.postDataJSON();
    state.writes.push(input);
    const review = cases.get(input.reviewToken);
    if (state.stale || !review || !review.actions.includes(input.action)) return stale();
    const { target, postId, commentId, reportedAt, reason } = review;
    const decision: Decision = {
      target, postId, commentId, reportedAt, reason, decidedAt: new Date().toISOString(),
      caseId: "019d4ed4-af10-7000-8000-00000000000" + state.writes.length,
      action: input.action, rationale: input.rationale,
    };
    if (decision.action === "restore-post") {
      const previous = state.history.find(item => item.postId === postId && item.action === "hide-post");
      if (!previous || previous.restoredByCaseId) return stale();
      decision.sourceCaseId = previous.caseId;
      previous.restoredByCaseId = decision.caseId;
    }
    state.history.unshift(decision);
    state.reports = state.reports.filter(item => item.postId !== postId);
    // The server may have committed the decision before its response was lost.
    return state.loseResponse ? route.abort("internetdisconnected") : send({ decision });
  });
  return state;
}

async function checkLayout(page: Page) {
  if (!await page.evaluate(() => "axe" in window)) await page.addScriptTag({ content: axe.source });
  const screen = await page.evaluate(async () => {
    await document.fonts.ready;
    const engine = (window as Window & { axe?: typeof axe }).axe;
    if (!engine) throw new Error("Accessibility checker unavailable");
    const { violations } = await engine.run({
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      resultTypes: ["violations"],
    });
    return {
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      issues: violations.map(rule => [rule.id, rule.nodes.map(node => [node.target, node.failureSummary])]),
    };
  });
  expect(screen.issues).toEqual([]);
  expect(screen.overflow).toBeLessThanOrEqual(1);
}

const more = (page: Page) => page.getByRole("button", { name: "More", exact: true });
const entry = (page: Page) => page.getByRole("link", { name: "Moderation", exact: true });
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true });

const confirmations = {
  "Dismiss report": "Confirm dismissal",
  "Hide post": "Confirm hiding this post",
  "Clear preview": "Confirm preview removal",
  "Remove comment": "Confirm removal",
  "Restore post": "Confirm restoration",
};

async function prepareDecision(page: Page, action: keyof typeof confirmations, rationale: Rationale) {
  await button(page, action).click();
  const dialog = page.getByRole("dialog");
  const confirm = dialog.getByRole("button", { name: confirmations[action], exact: true });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel("Reason for decision").selectOption(rationale);
  await expect(confirm).toBeEnabled();
  await expect(confirm).not.toBeFocused();
  return confirm;
}

test("guests and ordinary accounts have no moderation link or queue access", async ({ page, baseURL }) => {
  const state = await services(page, baseURL!);
  state.canModerate = false;
  await page.goto("/moderation/");
  const signIn = page.getByRole("main").getByRole("link", { name: "Sign in" });
  await expect(signIn).toHaveAttribute("href", "/auth/?next=%2Fmoderation%2F");
  await more(page).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(entry(page)).toHaveCount(0);
  await login(page, "/moderation/");
  await expect(page.getByRole("heading", { name: "Restricted access" })).toBeVisible();
  await more(page).click();
  await expect(button(page, "Sign out")).toBeVisible();
  await expect(entry(page)).toHaveCount(0);
  expect(state.requests).toBe(0);
});

test("moderators enter via More, filter the queue and page without reading report contents", async ({ page, baseURL }) => {
  let release!: () => void;
  const state = await services(page, baseURL!, new Promise(resolve => { release = resolve; }));
  state.pageSize = 2;
  await login(page, "/");
  await more(page).click();
  await entry(page).click();
  await expect(page).toHaveURL("/moderation/");
  try {
    await expect(page.getByText("Loading reports…")).toBeVisible();
  } finally {
    release();
  }
  await expect(button(page, /^Review post/)).toBeVisible();
  await page.getByRole("combobox", { name: "Report type" }).selectOption("comment");
  await page.getByRole("combobox", { name: "Report reason" }).selectOption("harassment");
  await expect.poll(() => state.queries.at(-1)).toMatchObject({ target: "comment", reason: "harassment" });
  await expect(button(page, /^Review post/)).toHaveCount(0);
  await expect(button(page, /^Review comment/)).toHaveCount(0);
  await expect(page.getByText("No matches on this page.")).toBeVisible();
  await expect(button(page, "Clear filters")).toBeVisible();
  await button(page, "Next page").click();
  await expect(button(page, /^Review comment/)).toBeVisible();
  expect(state.queries.at(-1)).toEqual({ target: "comment", reason: "harassment", cursor: "next-page" });
  await expect(button(page, "Next page")).toBeDisabled();
  await button(page, "Previous page").click();
  await expect(page.getByText("No matches on this page.")).toBeVisible();
  expect(state.queries.at(-1)).toEqual({ target: "comment", reason: "harassment" });
  await button(page, "Clear filters").tap();
  await expect(button(page, /^Review post/)).toBeVisible();
  expect(state.queries.at(-1)).toEqual({});
  expect(state.reviews).toEqual([]);
  expect(state.photos).toEqual([]);
  await checkLayout(page);
});

test("empty report filters reset both choices and any cursor without opening evidence", async ({ page, baseURL }) => {
  const state = await services(page, baseURL!);
  await page.setViewportSize({ width: 320, height: 568 });
  await login(page, "/moderation/");
  const type = page.getByRole("combobox", { name: "Report type" });
  const reason = page.getByRole("combobox", { name: "Report reason" });
  for (const control of [type, reason]) {
    await expect(control).toBeVisible();
    expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await type.selectOption("comment");
  await reason.selectOption("spam");
  await expect(page.getByText("No reports match these filters.")).toBeVisible();
  const clear = button(page, "Clear filters");
  await expect(clear).toBeInViewport();
  await checkLayout(page);
  state.pageSize = 2;
  await clear.tap();
  await expect(type).toHaveValue("");
  await expect(reason).toHaveValue("");
  await expect(button(page, /^Review post/)).toBeVisible();
  await type.selectOption("post");
  await button(page, "Next page").tap();
  await expect(page.getByText("No matches on this page.")).toBeVisible();
  await expect(button(page, "Previous page")).toBeEnabled();
  await expect(button(page, "Next page")).toBeDisabled();
  await clear.tap();
  await expect(button(page, /^Review post/)).toBeVisible();
  await expect(page.getByText("Page 1")).toBeVisible();
  expect(state.queries.at(-1)).toEqual({});
  await button(page, "Decisions").tap();
  await expect(page.getByText("No decisions recorded here yet.")).toBeVisible();
  await expect(clear).toHaveCount(0);
  expect(state.reviews).toEqual([]);
  expect(state.writes).toEqual([]);
});

test("removing a comment requires a separate review, rationale and confirmation", async ({ page, baseURL }) => {
  const state = await services(page, baseURL!);
  await page.setViewportSize({ width: 320, height: 568 });
  await login(page, "/moderation/");
  await button(page, /^Review comment/).click();
  await expect(page.getByText(comment)).toBeVisible();
  await expect(page.getByText("@river")).toBeVisible();
  await expect(button(page, "Show media")).toHaveCount(0);
  await expect(button(page, "Hide post")).toHaveCount(0);
  expect(state.reviews).toEqual([{ reportToken: "comment-token" }]);
  await checkLayout(page);
  await prepareDecision(page, "Remove comment", "harassment");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(state.writes).toEqual([]);
  await page.setViewportSize({ width: 568, height: 320 });
  const confirm = await prepareDecision(page, "Remove comment", "harassment");
  await checkLayout(page);
  await confirm.click();
  await expect(page.getByText("Comment removed. Decision recorded.")).toBeVisible();
  await expect(page.getByText(comment)).toHaveCount(0);
  await expect(button(page, /^Review comment/)).toHaveCount(0);
  expect(state.writes).toEqual([{ reviewToken: "review-1", action: "remove-comment", rationale: "harassment", confirm: true }]);
});

test("a post review fetches media only on request, uses its new token, and can be restored through history", async ({ page, baseURL }) => {
  const state = await services(page, baseURL!);
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page, "/moderation/");
  await button(page, /^Review post/).click();
  await expect(page.getByText(caption)).toBeVisible();
  expect(state.reviews).toEqual([{ reportToken: "post-token" }]);
  expect(state.photos).toEqual([]);
  await button(page, "Show media").click();
  await expect(page.getByRole("img", { name: "Photo 1 of 2" })).toBeVisible();
  expect(state.reviews[1]).toEqual({ reportToken: "post-token", includeMedia: true });
  await button(page, "Next photo").click();
  await expect(page.getByRole("img", { name: "Photo 2 of 2" })).toBeVisible();
  await checkLayout(page);
  await (await prepareDecision(page, "Hide post", "unsafe")).click();
  await expect(page.getByText("Post hidden. Decision recorded.")).toBeVisible();
  await expect(page.getByText(caption)).toHaveCount(0);
  await expect(page.locator('img[src*="review-photo"]')).toHaveCount(0);
  expect(state.writes).toEqual([{ reviewToken: "review-2", action: "hide-post", rationale: "unsafe", confirm: true }]);
  await button(page, "Decisions").click();
  await page.getByText("Case details").click();
  await expect(page.getByText(state.history[0].caseId, { exact: true })).toBeVisible();
  await button(page, /^Review hidden post/).click();
  await expect(page.getByText(caption)).toBeVisible();
  expect(state.reviews[2]).toEqual({ caseId: state.history[0].caseId });
  await expect(page.locator('img[src*="review-photo"]')).toHaveCount(0);
  await (await prepareDecision(page, "Restore post", "appeal")).click();
  await expect(page.getByText("Post restored. Decision recorded.")).toBeVisible();
  await expect(page.getByText("Post hidden · Restored")).toBeVisible();
  await expect(page.getByText(caption)).toHaveCount(0);
  await expect(button(page, /^Review hidden post/)).toHaveCount(0);
  expect(state.writes[1]).toEqual({ reviewToken: "review-3", action: "restore-post", rationale: "appeal", confirm: true });
});

test("only intentional swipes on revealed photos change the review image", async ({ page, baseURL }) => {
  const state = await services(page, baseURL!);
  await page.setViewportSize({ width: 390, height: 640 });
  await login(page, "/moderation/");
  await button(page, /^Review post/).tap();
  const touch = await page.context().newCDPSession(page);
  async function swipe(element: Locator, dx: number, dy = 0, twoFingers = false) {
    const before = await element.evaluate(node => {
      node.scrollIntoView({ block: "center", behavior: "instant" });
      return window.scrollY;
    });
    const box = (await element.boundingBox())!;
    const points = (fraction: number) => {
      const x = box.x + box.width / 2 + dx * fraction;
      const y = box.y + box.height / 2 + dy * fraction;
      return twoFingers ? [{ x, y, id: 1 }, { x, y: y + 55, id: 2 }] : [{ x, y }];
    };
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points(-0.5) });
    await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: points(0.5) });
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    return before;
  }
  await swipe(page.getByText(caption), -160);
  expect(state.photos).toEqual([]);
  await button(page, "Show media").tap();
  const first = page.getByRole("img", { name: "Photo 1 of 2" });
  const second = page.getByRole("img", { name: "Photo 2 of 2" });
  await expect(first).toBeVisible();
  await swipe(first, -18);
  await swipe(first, -120, 0, true);
  await page.evaluate(() => { Object.defineProperty(window.visualViewport, "scale", { configurable: true, value: 2 }); });
  await swipe(first, -160);
  await page.evaluate(() => Reflect.deleteProperty(window.visualViewport!, "scale"));
  await swipe(first, 160);
  await expect(first).toBeVisible();
  expect(state.photos).toEqual(["/editorial/01.webp"]);
  await swipe(first, -160, 10);
  await expect(second).toBeVisible();
  await expect(button(page, "Next photo")).toBeDisabled();
  await expect(page.locator('img[src*="review-photo"]')).toHaveCount(1);
  expect(state.photos).toEqual(["/editorial/01.webp", "/editorial/02.webp"]);
  await swipe(second, 160);
  await expect(first).toBeVisible();
  const before = await swipe(first, -60, -145);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before);
  await expect(first).toBeVisible();
  await touch.detach();
  await expect(page).toHaveURL("/moderation/");
  expect(state.reviews).toHaveLength(2);
  expect(state.writes).toEqual([]);
  await button(page, "Next photo").tap();
  await expect(second).toBeVisible();
  await button(page, "Reload media").tap();
  await expect(first).toBeVisible();
  expect(state.reviews).toHaveLength(3);
});

test("appeal lookup shows only the matching decision and checks restore eligibility separately", async ({ page, baseURL }) => {
  const state = await services(page, baseURL!);
  const id = "019d4ed4-af10-7000-8000-000000000001";
  const other = "019d4ed4-af10-7000-8000-000000000002";
  const action: Decision = {
    target: "post", postId: "one", caseId: id, reason: "unsafe", reportedAt, decidedAt: reportedAt,
    action: "hide-post", rationale: "unsafe",
  };
  state.history.push(action, { ...action, caseId: other, postId: "two", unavailable: true });
  await login(page, "/moderation/");
  await button(page, "Decisions").click();
  await expect(page.getByText("Restoration unavailable")).toBeVisible();
  const search = page.getByRole("textbox", { name: "Case ID" });
  await search.fill("wrong");
  await button(page, "Find case").click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("complete case ID");
  expect(state.lookups).toEqual([]);
  await search.fill(id.toUpperCase());
  await button(page, "Find case").click();
  await expect(page.getByText("Post hidden", { exact: true })).toHaveCount(1);
  await expect(page.getByText("Restoration unavailable")).toHaveCount(0);
  expect(state.lookups).toEqual([id]);
  expect(state.reviews).toEqual([]);
  expect(state.photos).toEqual([]);
  await expect(page).toHaveURL("/moderation/");
  await checkLayout(page);
  action.unavailable = true;
  await button(page, /^Review hidden post/).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("no longer available");
  await expect(button(page, /^Review hidden post/)).toHaveCount(0);
  await button(page, "Clear case search").click();
  await expect(page.getByText("Restoration unavailable")).toHaveCount(2);
  expect(state.writes).toEqual([]);
});

test("a stale preview cannot reveal member content or silently resubmit a decision", async ({ page, baseURL }) => {
  const state = await services(page, baseURL!);
  await login(page, "/moderation/");
  await button(page, /^Review preview/).click();
  await expect(page.getByText(preview)).toBeVisible();
  await expect(page.getByText(caption)).toHaveCount(0);
  await expect(button(page, "Show media")).toHaveCount(0);
  await expect(button(page, "Hide post")).toHaveCount(0);
  state.stale = true;
  await (await prepareDecision(page, "Clear preview", "rights")).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("The report changed or expired.");
  await expect(page.getByText(preview)).toHaveCount(0);
  await expect(button(page, "Clear preview")).toHaveCount(0);
  expect(state.reviews).toEqual([{ reportToken: "preview-token" }]);
  expect(state.writes).toHaveLength(1);
  state.stale = false;
  state.reports = [{ ...reports[1], reportToken: "updated-token" }];
  await button(page, "Refresh list").click();
  await button(page, /^Review preview/).click();
  await expect(page.getByText(preview)).toBeVisible();
  expect(state.reviews[1]).toEqual({ reportToken: "updated-token" });
  expect(state.writes).toHaveLength(1);
});

test("an unattended review clears photos, text and confirmations without polling", async ({ page, baseURL }) => {
  const state = await services(page, baseURL!);
  await login(page, "/moderation/");
  await page.clock.install();
  await button(page, /^Review post/).click();
  await button(page, "Show media").click();
  await expect(page.getByRole("img", { name: "Photo 1 of 2" })).toBeVisible();
  await prepareDecision(page, "Hide post", "unsafe");
  const requests = state.requests;
  await page.clock.fastForward(15 * 60 * 1000 + 100);
  await expect(page.getByRole("main").getByRole("alert")).toContainText("review expired");
  await expect(page.getByText(caption)).toHaveCount(0);
  await expect(page.locator('img[src*="review-photo"]')).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(state.writes).toEqual([]);
  expect(state.requests).toBe(requests);
});

test("losing moderator privileges immediately clears sensitive review text and photos", async ({ page, baseURL }) => {
  const state = await services(page, baseURL!);
  await login(page, "/moderation/");
  await button(page, /^Review post/).click();
  await button(page, "Show media").click();
  await expect(page.getByRole("img", { name: "Photo 1 of 2" })).toBeVisible();
  const confirm = await prepareDecision(page, "Hide post", "unsafe");
  state.canModerate = false;
  await confirm.click();
  await expect(page.getByRole("heading", { name: "Restricted access" })).toBeVisible();
  await expect(page.getByText(caption)).toHaveCount(0);
  await expect(page.locator('img[src*="review-photo"]')).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(button(page, /^Review post/)).toHaveCount(0);
  expect(state.history).toEqual([]);
  await more(page).click();
  await expect(button(page, "Sign out")).toBeVisible();
  await expect(entry(page)).toHaveCount(0);
});

for (const offline of [true, false]) {
  test(`a decision ${offline ? "made offline" : "with a lost response"} never replays on reconnect`, async ({ page, context, baseURL }) => {
    const state = await services(page, baseURL!);
    await login(page, "/moderation/");
    await button(page, /^Review comment/).click();
    const confirm = await prepareDecision(page, "Dismiss report", "no-violation");
    if (offline) await context.setOffline(true);
    state.loseResponse = !offline;
    await confirm.click();
    await expect(page.getByRole("main").getByRole("alert")).toContainText("Check Decisions before trying again.");
    expect(state.writes).toHaveLength(offline ? 0 : 1);
    state.loseResponse = false;
    await context.setOffline(false);
    await button(page, "Decisions").click();
    await expect(page.getByText(offline ? "No decisions recorded here yet." : "Report dismissed")).toBeVisible();
    await button(page, "Open reports").click();
    await expect(button(page, /^Review post/)).toBeVisible();
    await expect(button(page, /^Review comment/)).toHaveCount(offline ? 1 : 0);
    expect(state.writes).toHaveLength(offline ? 0 : 1);
    expect(state.history).toHaveLength(offline ? 0 : 1);
  });
}
