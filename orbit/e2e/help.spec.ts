import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "./local-test";
import type { Category, Submission, SupportCase } from "../apps/web/src/features/support/support-api";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const noticeCaseId = "0193eeda-036f-7048-82ab-4f927c129aba";

function conversation(category: Category, status: SupportCase["status"]): SupportCase {
  const now = new Date().toISOString();
  return {
    category, status, id: randomUUID(), revision: randomUUID(),
    createdAt: now, updatedAt: now, expiresAt: Math.floor(Date.now() / 1000) + 90 * 86400,
    messages: [
      { author: "YOU", body: "A private question", createdAt: now },
      { author: "SUPPORT", body: "A private reply", createdAt: now },
    ],
  };
}

async function services(page: Page, baseURL?: string) {
  const origin = new URL(baseURL!).origin;
  const state = {
    cases: [] as SupportCase[],
    submissions: [] as Submission[],
    withdrawals: [] as string[],
    failPost: 0,
    failRead: 0,
    failWithdrawal: 0,
    reads: 0,
    holdRead: Promise.resolve(),
  };
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    const send = (json: unknown, status = 200) => route.fulfill({ json, status, headers: cors });
    if (request.method() === "OPTIONS") return send({});
    if (["identitytoolkit.googleapis.com", "securetoken.googleapis.com"].includes(url.hostname)) {
      return mockIdentity(route);
    }
    if (url.pathname === "/me") return send({ status: "ready", user: viewer });
    if (url.pathname === "/me/activity") return send({ events: [{
      id: "0193ee1b-036f-7f97-895f-6d1279c1753a", caseId: noticeCaseId,
      kind: "MODERATION", action: "hide-post", rationale: "rights", postId: "post-test",
      createdAt: new Date().toISOString(), read: true,
    }] });
    if (url.pathname === "/me/memberships") return send({ enabled: false, memberships: [] });
    if (url.pathname === "/profiles/tester") return send({ profile: { ...viewer, counts: { posts: 0, likes: "0" } } });
    if (url.pathname === "/profiles/tester/posts") return send({ posts: [] });
    if (!url.pathname.startsWith("/me/support")) return route.abort();
    if (!request.headers().authorization?.startsWith("Bearer ")) return send({}, 401);
    if (request.method() === "GET") {
      state.reads++;
      await state.holdRead;
      if (state.failRead) return send({}, state.failRead);
      return send({ cases: state.cases });
    }
    let updated: SupportCase;
    if (request.method() === "POST") {
      const input: Submission = request.postDataJSON();
      state.submissions.push(input);
      if (state.failPost === -1) return route.abort();
      if (state.failPost) return send({ message: "Send failed" }, state.failPost);
      const previous = state.cases.find(item => item.category === input.category);
      if (input.revision !== previous?.revision) return send({}, 409);
      updated = conversation(input.category, "OPEN");
      const ongoing = previous?.status === "REPLIED" || previous?.status === "OPEN";
      if (ongoing) updated.id = previous.id;
      updated.messages = [
        ...(ongoing ? previous.messages : []),
        { author: "YOU", body: input.message, createdAt: updated.createdAt },
      ];
    } else if (request.method() === "DELETE") {
      if (state.failWithdrawal) return send({}, state.failWithdrawal);
      const previous = state.cases.find(item => item.category === url.pathname.split("/").at(-1));
      if (!previous || previous.revision !== url.searchParams.get("revision")) return send({}, 409);
      state.withdrawals.push(previous.revision);
      updated = { ...previous, status: "WITHDRAWN", messages: [], revision: randomUUID() };
    } else return route.abort();
    state.cases = [updated, ...state.cases.filter(item => item.category !== updated.category)];
    return send({ case: updated });
  });
  return state;
}

function holdInboxRead(state: { holdRead: Promise<void> }) {
  let release!: () => void;
  state.holdRead = new Promise<void>(resolve => { release = resolve; });
  return release;
}

test("both guest navigation links keep the selected support topic through sign-in", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  const path = "/help/?category=APPEAL";
  const destination = "/auth/?next=" + encodeURIComponent(path);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(path);
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sign in" }))
    .toHaveAttribute("href", destination);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "More", exact: true }).click();
  const signIn = page.getByRole("dialog").getByRole("link", { name: "Sign in" });
  await expect(signIn).toHaveAttribute("href", destination);
  await signIn.click();
  await expect(page).toHaveURL(destination);
  await page.getByLabel("Email address").fill(viewer.email);
  await page.getByLabel("Password", { exact: true }).fill("example-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(path);
  await expect(page.getByRole("heading", { name: "Moderation appeal" })).toBeVisible();
  expect(state.submissions).toEqual([]);
});

test("guests see guidance and sign in to explicitly request a closure review", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  await page.goto("/help/?category=CLOSURE");
  await page.getByText("Where do I manage payments?").click();
  await expect(page.getByRole("link", { name: "Memberships", exact: true })).toHaveAttribute("href", "/me/subscriptions/");
  await page.getByText("How do I report a post or comment?").click();
  await expect(page.getByText(/flag next to a comment/)).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveCount(0);
  expect(state.reads).toBe(0);
  await page.getByRole("link", { name: "Sign in for support" }).click();
  await page.getByLabel("Email address").fill(viewer.email);
  await page.getByLabel("Password", { exact: true }).fill("example-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL("/help/?category=CLOSURE");
  const send = page.getByRole("button", { name: "Request a review" });
  await page.getByRole("textbox").fill("  Please review my account.  ");
  await expect(send).toBeDisabled();
  await page.getByRole("checkbox", { name: /review my account closure/ }).check();
  await expect(send).toBeEnabled();
  expect(state.submissions).toHaveLength(0);
  await send.click();
  await expect(page.getByText("Message sent for manual review.")).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveCount(0);
  expect(state.submissions).toEqual([{
    category: "CLOSURE", message: "Please review my account.", requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
  }]);
  expect(state.reads).toBe(1);
});

test("inserting a notice ID preserves the draft, message limit and explicit update retries", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  const open = conversation("APPEAL", "OPEN");
  open.canAddDetails = true;
  state.cases = [open];
  const destinations: string[] = [];
  page.on("request", request => destinations.push(request.url()));
  await login(page, "/activity/?notices=1");
  await page.getByRole("link", { name: "Appeal decision" }).tap();
  const insert = page.getByRole("button", { name: "Insert case ID" });
  const message = page.getByRole("textbox");
  await expect(page.getByRole("button", { name: "Add another case" })).toBeVisible();
  await expect(insert).toHaveCount(0);
  await page.getByRole("button", { name: "Add another case" }).tap();
  await expect(message).toHaveValue("");
  const reference = "Case ID " + noticeCaseId + "\n";
  const draft = "I own this image.".padEnd(1200 - reference.length, "x");
  await message.fill(draft + "x");
  await expect(insert).toBeDisabled();
  await expect(message).toHaveValue(draft + "x");
  await message.fill(draft);
  await insert.tap();
  await expect(message).toHaveValue(reference + draft);
  await expect(message).toBeFocused();
  await expect(insert).toHaveCount(0);
  expect(state.submissions).toHaveLength(0);
  expect(await page.evaluate(() => JSON.stringify([location.href, history.state, localStorage, sessionStorage])))
    .not.toContain(noticeCaseId);
  const send = page.getByRole("button", { name: "Send update" });
  state.failPost = 429;
  await send.tap();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Wait a minute");
  await expect(message).toHaveValue(reference + draft);
  state.failPost = 0;
  await send.tap();
  await expect(page.getByText("Message sent for manual review.")).toBeVisible();
  expect(state.submissions).toHaveLength(2);
  expect(state.submissions[0]).toEqual({
    category: "APPEAL", message: reference + draft, revision: open.revision, requestId: expect.any(String),
  });
  expect(state.submissions[1]).toEqual(state.submissions[0]);
  expect(destinations.every(url => !url.includes(noticeCaseId))).toBe(true);
});

test("a focus refresh allows local appeal edits while blocking writes and duplicate reads", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.cases = [{ ...conversation("APPEAL", "OPEN"), canAddDetails: true }];
  await login(page, "/activity/?notices=1");
  await page.getByRole("link", { name: "Appeal decision" }).tap();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Withdraw request").tap();
  await expect(button("Confirm withdrawal")).toBeEnabled();
  const reads = state.reads;
  const release = holdInboxRead(state);
  const focus = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const message = page.getByRole("textbox");
  const draft = "Please review my photograph.";
  try {
    await focus();
    await expect.poll(() => state.reads).toBe(reads + 1);
    await expect(button("Refresh requests")).toBeDisabled();
    await expect(button("Confirm withdrawal")).toBeDisabled();
    await expect(button("All requests")).toBeEnabled();
    await button("Keep request").tap();
    await button("Add another case").tap();
    await message.fill(draft);
    await focus();
    await expect(button("Insert case ID")).toBeEnabled();
    await button("Insert case ID").tap();
    await expect(message).toBeFocused();
    await expect(message).toHaveValue("Case ID " + noticeCaseId + "\n" + draft);
    await expect(button("Send update")).toBeDisabled();
    await expect(button("Withdraw request")).toBeDisabled();
    expect(state.reads).toBe(reads + 1);
  } finally {
    release();
  }
  await expect(button("Send update")).toBeEnabled();
  await expect(message).toHaveValue("Case ID " + noticeCaseId + "\n" + draft);
  expect(state.submissions).toHaveLength(0);
  expect(state.withdrawals).toHaveLength(0);
});

test("a private case ID offer expires on support revision changes or loss of access", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  const insert = page.getByRole("button", { name: "Insert case ID" });
  const appeal = page.getByRole("link", { name: "Appeal decision" });
  await login(page, "/activity/?notices=1");
  await appeal.tap();
  await expect(insert).toBeVisible();
  state.cases = [conversation("APPEAL", "REPLIED")];
  await page.getByRole("button", { name: "Refresh requests" }).tap();
  await expect(page.getByText("A private reply")).toBeVisible();
  await expect(insert).toHaveCount(0);
  await page.goBack();
  await appeal.tap();
  await expect(insert).toBeVisible();
  state.failRead = 403;
  await page.getByRole("button", { name: "Refresh requests" }).tap();
  await expect(page.getByRole("heading", { name: "Sign in again" })).toBeVisible();
  await expect(insert).toHaveCount(0);
  state.failRead = 0;
  await page.getByRole("button", { name: "Sign out and sign in again" }).tap();
  await page.getByLabel("Email address").fill(viewer.email);
  await page.getByLabel("Password", { exact: true }).fill("example-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).tap();
  await expect(page).toHaveURL("/help/?category=APPEAL");
  await expect(page.getByRole("textbox", { name: /Your follow-up/ })).toHaveValue("");
  await expect(insert).toHaveCount(0);
  expect(state.submissions).toEqual([]);
});

test("an appeal shares the case ID only in the private message after the author sends it", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  const caseId = "0193eeda-036f-7048-82ab-4f927c129aba";
  const content = `Please review case ${caseId}. I took this photograph.`;
  const destinations: string[] = [];
  page.on("request", request => destinations.push(request.url()));
  await login(page, "/help/?category=APPEAL");
  const message = page.getByRole("textbox");
  await expect(message).toHaveAccessibleDescription(/case ID.*Activity → Notices.*Never include passwords/);
  await expect(page.getByRole("button", { name: "Insert case ID" })).toHaveCount(0);
  const send = page.getByRole("button", { name: "Send request" });
  await expect(send).toBeDisabled();
  await message.fill(content);
  expect(state.submissions).toEqual([]);
  await send.click();
  await expect(page.getByText("Message sent for manual review.")).toBeVisible();
  await expect(page.getByText(content)).toBeVisible();
  expect(state.submissions).toEqual([{
    category: "APPEAL", message: content, requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
  }]);
  expect(destinations.every(url => !url.includes(caseId))).toBe(true);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(caseId);
});

for (const category of ["APPEAL", "SAFETY"] as const) {
  test(`an open ${category} accepts another incident after explicit confirmation`, async ({ page, baseURL }) => {
    const state = await services(page, baseURL);
    const open = conversation(category, "OPEN");
    open.messages = open.messages.slice(0, 1);
    open.canAddDetails = true;
    state.cases = [open];
    await login(page, "/help/?category=" + category);
    const add = page.getByRole("button", { name: category === "APPEAL" ? "Add another case" : "Add an incident" });
    await expect(add).toBeVisible();
    await expect(page.getByRole("textbox")).toHaveCount(0);
    await add.click();
    const field = page.getByRole("textbox", { name: /Additional details/ });
    const send = page.getByRole("button", { name: "Send update" });
    await expect(send).toBeDisabled();
    await field.fill("A different incident");
    expect(state.submissions).toEqual([]);
    state.failPost = 429;
    await send.click();
    await expect(page.getByRole("main").getByRole("alert")).toContainText("Wait a minute");
    await expect(field).toHaveValue("A different incident");
    state.failPost = 0;
    await send.click();
    await expect(page.getByText("Message sent for manual review.")).toBeVisible();
    await expect(page.getByText("A private question")).toBeVisible();
    await expect(page.getByText("A different incident")).toBeVisible();
    await expect(add).toHaveCount(0);
    expect(state.submissions[0]).toEqual({
      category, message: "A different incident", revision: open.revision, requestId: expect.any(String),
    });
    expect(state.submissions[1]).toEqual(state.submissions[0]);
  });
}

test("Studio account settings link to a review request without submitting it", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  await login(page);
  await page.getByRole("button", { name: "Account settings" }).click();
  await page.getByRole("link", { name: "Request account closure" }).click();
  await expect(page).toHaveURL("/help/?category=CLOSURE");
  await expect(page.getByRole("checkbox")).not.toBeChecked();
  expect(state.submissions).toHaveLength(0);
});

test("a reply can be followed up and withdrawn only after confirmation", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  const original = conversation("SAFETY", "REPLIED");
  state.cases = [original];
  await login(page, "/help/");
  await page.getByRole("button", { name: /Safety and privacy.*Reply received/ }).click();
  await expect(page.getByText("A private reply")).toBeVisible();
  await page.getByRole("textbox").fill("Thank you");
  await page.getByRole("button", { name: "Send follow-up" }).click();
  await expect(page.getByText("Thank you")).toBeVisible();
  expect(state.submissions[0].revision).toBe(original.revision);
  const nextRevision = state.cases[0].revision;
  await page.getByRole("button", { name: "Withdraw request" }).click();
  await page.getByRole("button", { name: "Keep request" }).click();
  expect(state.withdrawals).toHaveLength(0);
  await page.getByRole("button", { name: "Withdraw request" }).click();
  await page.getByRole("button", { name: "Confirm withdrawal" }).click();
  await expect(page.getByText("Request withdrawn. Messages cleared.")).toBeVisible();
  expect(state.withdrawals).toEqual([nextRevision]);
  await expect(page.getByText("A private reply")).toHaveCount(0);
  await expect(page.getByText(/replace the previous withdrawn request/)).toBeVisible();
});

test("refreshing a stale conversation preserves text and retries use the same request ID", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.cases = [conversation("APPEAL", "CLOSED")];
  await login(page, "/help/");
  await page.getByRole("button", { name: /Moderation appeal/ }).click();
  await expect(page.getByText(/replace the previous conversation/)).toBeVisible();
  const message = page.getByRole("textbox");
  await expect(message).toHaveAttribute("maxlength", "1200");
  await message.fill("A different decision");
  state.cases = [conversation("APPEAL", "CLOSED")];
  const send = page.getByRole("button", { name: "Send request" });
  await send.click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("This request has changed.");
  await page.getByRole("button", { name: "Refresh requests" }).click();
  await expect(message).toHaveValue("A different decision");
  state.failPost = 429;
  await send.click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Wait a minute");
  state.failPost = -1;
  await send.click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Couldn’t confirm the change.");
  state.failPost = 0;
  await send.click();
  await expect(page.getByText("Message sent for manual review.")).toBeVisible();
  expect(state.submissions).toHaveLength(4);
  expect(state.submissions[0].requestId).not.toEqual(state.submissions[1].requestId);
  expect(state.submissions[1]).toEqual(state.submissions[2]);
  expect(state.submissions[2]).toEqual(state.submissions[3]);
});

test("a draft survives canceled Activity links and leaves only after confirmation", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  const path = "/help/?category=APPEAL";
  const draft = "Private unfinished appeal";
  await login(page, path);
  const historyLength = await page.evaluate(() => history.length);
  const field = page.getByRole("textbox");
  await field.fill(draft);
  const warnings: string[] = [];
  let discard = false;
  page.on("dialog", prompt => {
    warnings.push(prompt.message());
    return discard ? prompt.accept() : prompt.dismiss();
  });

  await page.getByRole("banner").getByRole("link", { name: "Activity" }).tap();
  await expect(page).toHaveURL(path);
  await expect(field).toHaveValue(draft);
  await page.getByRole("button", { name: "More", exact: true }).tap();
  const menu = page.getByRole("dialog");
  await menu.getByRole("link", { name: "Activity" }).tap();
  await expect(menu).toBeVisible();
  await menu.getByRole("button", { name: "Close more on orbit" }).tap();
  await page.getByText("Can I appeal a moderation decision?").tap();
  const notices = page.getByRole("link", { name: "Activity → Notices" });
  await notices.tap();
  await expect(field).toHaveValue(draft);
  expect(warnings).toEqual(Array(3).fill("Discard your unsent message?"));
  expect(await page.evaluate(() => history.length)).toBe(historyLength);
  discard = true;
  await notices.tap();
  await expect(page).toHaveURL("/activity/?notices=1");
  expect(warnings).toHaveLength(4);
  await page.goBack();
  await expect(page).toHaveURL(path);
  await expect(field).toHaveValue("");
  expect(await page.evaluate(() => JSON.stringify([history.state, localStorage, sessionStorage]))).not.toContain(draft);
  expect(state.submissions).toEqual([]);
});

test("Back can be canceled without adding history or trapping an empty support editor", async ({ page, baseURL }) => {
  await services(page, baseURL);
  await login(page, "/activity/?notices=1");
  await page.getByRole("link", { name: "Appeal decision" }).tap();
  await page.getByRole("button", { name: "Insert case ID" }).tap();
  const prompt = page.waitForEvent("dialog");
  await page.evaluate(() => history.back());
  const warning = await prompt;
  expect(warning.message()).toBe("Discard your unsent message?");
  await warning.dismiss();
  await expect(page).toHaveURL("/help/?category=APPEAL");
  await expect(page.getByRole("textbox")).toHaveValue("Case ID " + noticeCaseId + "\n");
  await page.getByRole("textbox").fill("");
  await page.goBack();
  await expect(page).toHaveURL("/activity/?notices=1");
});

test("private messages and unsent text disappear on sign-out", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.cases = [conversation("ACCOUNT", "REPLIED")];
  await login(page, "/help/");
  await page.getByRole("button", { name: /Account access/ }).click();
  await expect(page.getByText("A private reply")).toBeVisible();
  await page.getByRole("textbox").fill("Sensitive unsent question");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/");
  await page.goto("/help/");
  await expect(page.getByRole("link", { name: "Sign in for support" })).toBeVisible();
  await expect(page.getByText("A private reply")).toHaveCount(0);
  expect(state.reads).toBe(1);
  expect(await page.evaluate(() => /Sensitive unsent question|A private reply/.test(
    JSON.stringify([localStorage, sessionStorage]),
  ))).toBe(false);
});

test("refresh reconciles a lost response without sending a duplicate follow-up", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.failPost = -1;
  await login(page, "/help/");
  await page.getByRole("button", { name: "Billing and memberships" }).click();
  await expect(page).toHaveURL("/help/?category=BILLING");
  await page.getByRole("textbox").fill("A private question");
  await page.getByRole("button", { name: "Send request" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Couldn’t confirm");
  // The write succeeded even though its response was lost. Support has now replied.
  state.cases = [conversation("BILLING", "REPLIED")];
  await page.getByRole("button", { name: "Refresh requests" }).click();
  await expect(page.getByText("A private reply")).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveValue("");
  await expect(page.getByRole("button", { name: "Send follow-up" })).toBeDisabled();
  await page.getByRole("button", { name: "All requests" }).click();
  await expect(page).toHaveURL("/help/");
  expect(state.submissions).toHaveLength(1);
});

test("a case ID inserted while checking a lost response stays in the edited draft", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.failPost = -1;
  await login(page, "/activity/?notices=1");
  await page.getByRole("link", { name: "Appeal decision" }).tap();
  const message = page.getByRole("textbox");
  await message.fill("A private question");
  await page.getByRole("button", { name: "Send request" }).tap();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Couldn’t confirm");
  state.cases = [conversation("APPEAL", "REPLIED")];
  const refresh = page.getByRole("button", { name: "Refresh requests" });
  const release = holdInboxRead(state);
  try {
    await refresh.tap();
    await expect(refresh).toBeDisabled();
    await page.getByRole("button", { name: "Insert case ID" }).tap();
    await expect(message).toHaveValue("Case ID " + noticeCaseId + "\nA private question");
  } finally {
    release();
  }
  await expect(page.getByText("A private reply")).toBeVisible();
  await expect(message).toHaveValue("Case ID " + noticeCaseId + "\nA private question");
  await expect(page.getByRole("button", { name: "Insert case ID" })).toHaveCount(0);
  expect(state.submissions).toHaveLength(1);
});

test("a transient refresh preserves the draft, then a denied focus check clears it", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.cases = [conversation("SAFETY", "REPLIED")];
  await login(page, "/help/?category=SAFETY");
  const message = page.getByRole("textbox");
  await message.fill("Sensitive draft");
  await expect(page.getByText(/can’t guarantee a response time/)).toBeVisible();
  state.failRead = 503;
  await page.getByRole("button", { name: "Refresh requests" }).click();
  await expect(page.getByText(/Couldn’t refresh/)).toBeVisible();
  await expect(message).toHaveValue("Sensitive draft");
  await expect(page.getByText("A private reply")).toBeVisible();

  state.failRead = 401;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const reauthenticate = page.getByRole("button", { name: "Sign out and sign in again" });
  await expect(reauthenticate).toBeVisible();
  await expect(page.getByText("A private reply")).toHaveCount(0);
  await expect(message).toHaveCount(0);
  await reauthenticate.click();
  await expect(page.getByLabel("Email address")).toBeVisible();
  state.failRead = 0;
  state.cases = [];
  await page.getByLabel("Email address").fill(viewer.email);
  await page.getByLabel("Password", { exact: true }).fill("example-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL("/help/?category=SAFETY");
  await expect(message).toHaveValue("");
  await expect(page.getByText("A private reply")).toHaveCount(0);
});

test("access loss on send or withdrawal clears private content immediately", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  state.cases = [conversation("ACCOUNT", "REPLIED")];
  await login(page, "/help/?category=ACCOUNT");
  await page.getByRole("textbox").fill("Sensitive follow-up");
  state.failPost = 403;
  await page.getByRole("button", { name: "Send follow-up" }).click();
  await expect(page.getByRole("heading", { name: "Sign in again" })).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveCount(0);
  await expect(page.getByText("A private reply")).toHaveCount(0);

  await page.reload();
  await expect(page.getByText("A private reply")).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveValue("");
  state.failWithdrawal = 401;
  await page.getByRole("button", { name: "Withdraw request" }).click();
  await page.getByRole("button", { name: "Confirm withdrawal" }).click();
  await expect(page.getByRole("heading", { name: "Sign in again" })).toBeVisible();
  await expect(page.getByText("A private reply")).toHaveCount(0);
  await expect(page.getByRole("textbox")).toHaveCount(0);
});

test("a delayed send cannot restore messages after signing into a new session", async ({ page, baseURL }) => {
  const state = await services(page, baseURL);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/me/support", async route => {
    if (route.request().method() !== "POST") return route.fallback();
    await pending;
    await route.fulfill({ headers: cors, json: { case: conversation("ACCOUNT", "REPLIED") } });
  });
  await login(page, "/help/?category=ACCOUNT");
  await page.getByRole("textbox").fill("Send from the old session");
  const started = page.waitForRequest(request => request.method() === "POST" && request.url().endsWith("/me/support"));
  await page.getByRole("button", { name: "Send request" }).click();
  const request = await started;
  const more = page.getByRole("button", { name: "More", exact: true });
  await more.click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/");
  await more.click();
  await page.getByRole("link", { name: "Help & support" }).click();
  await page.getByRole("link", { name: "Sign in for support" }).click();
  await page.getByLabel("Email address").fill(viewer.email);
  await page.getByLabel("Password", { exact: true }).fill("example-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Account access" }).click();
  await page.getByRole("textbox").fill("New session draft");
  expect(state.reads).toBeGreaterThan(1);
  release();
  await (await request.response())?.finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.getByRole("textbox")).toHaveValue("New session draft");
  await expect(page.getByText("A private reply")).toHaveCount(0);
});

test("sign-in and private help fields stay above a landscape keyboard when one line fits", async ({ page, baseURL }) => {
  await services(page, baseURL);
  await page.setViewportSize({ width: 874, height: 402 });
  await page.goto("/auth/?next=" + encodeURIComponent("/help/?category=SAFETY"));
  async function checkField(name: RegExp) {
    const field = page.getByRole("textbox", { name });
    await field.click();
    await page.evaluate(() => {
      const viewport = window.visualViewport!;
      Object.defineProperty(viewport, "height", { value: 114, configurable: true });
      // iOS can report the page's own scroll correction in offsetTop.
      Object.defineProperty(viewport, "offsetTop", { value: 121, configurable: true });
      viewport.dispatchEvent(new Event("resize"));
    });
    await expect.poll(() => field.evaluate(element => {
      const { top, bottom } = element.getBoundingClientRect();
      return top >= 46 && bottom <= 114;
    })).toBe(true);
    await expect(field).toBeFocused();
    await expect(page.getByText(/Rotate to portrait for more typing space/)).not.toBeVisible();
    await page.evaluate(() => {
      const viewport = window.visualViewport!;
      Reflect.deleteProperty(viewport, "height");
      Reflect.deleteProperty(viewport, "offsetTop");
      viewport.dispatchEvent(new Event("resize"));
    });
  }
  await checkField(/Email address/);
  await page.getByLabel("Email address").fill(viewer.email);
  await page.getByLabel("Password", { exact: true }).fill("example-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await checkField(/Your message/);
});
