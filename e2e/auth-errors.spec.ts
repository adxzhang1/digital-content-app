import { expect, test, type Page } from "./local-test";
import { cors, mockIdentity, viewer } from "./mock-identity";

test.use({ viewport: { width: 402, height: 720 }, isMobile: true, hasTouch: true });

async function mockAuth(page: Page) {
  const state = {
    attempts: [] as { username: string; displayName: string }[],
    rejectWith: "",
  };
  let onboarded = false;
  await page.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    const send = (json: unknown, status = 200) => route.fulfill({ headers: cors, json, status });
    if (request.method() === "OPTIONS") return send({});
    if (["identitytoolkit.googleapis.com", "securetoken.googleapis.com"].includes(url.hostname)) {
      if (state.rejectWith && /accounts:(signUp|signInWithPassword|sendOobCode)$/.test(url.pathname)) {
        return send({ error: { code: 400, message: state.rejectWith } }, 400);
      }
      return mockIdentity(route);
    }
    if (url.pathname === "/me") {
      return send(onboarded
        ? { status: "ready", user: { ...viewer, ...state.attempts.at(-1) } }
        : { status: "needs_onboarding" });
    }
    if (url.pathname === "/me/onboarding" && request.method() === "POST") {
      const payload = request.postDataJSON();
      state.attempts.push(payload);
      if (payload.username === "sunset") return send({ code: "ONBOARDING_CONFLICT" }, 409);
      onboarded = true;
      return send({}, 201);
    }
    if (url.pathname === "/me/activity") return send({ events: [] });
    return route.fallback();
  });
  return state;
}

test("editing a rejected username clears only its own error and preserves the return path", async ({ page }) => {
  const state = await mockAuth(page);
  await page.goto("/auth/?mode=signup&next=%2Factivity%2F");
  await page.getByLabel("Email address").fill(viewer.email);
  await page.getByLabel("Password", { exact: true }).fill("example-password");
  await page.getByRole("button", { name: "Create account" }).tap();
  const name = page.getByLabel("Display name");
  const username = page.getByLabel("Username");
  const submit = page.getByRole("button", { name: "Finish setup" });
  const error = page.locator("form").getByRole("alert");
  await name.fill("   ");
  await username.fill("abc");
  await submit.tap();
  await expect(name).toHaveAccessibleDescription("Enter your display name.");
  await name.fill("Avery Bell");
  await expect(error).toHaveCount(0);
  await submit.tap();
  await expect(username).toHaveAccessibleDescription(/Start and end with a letter or number/);
  await username.fill("@Sunset");
  await expect(error).toHaveCount(0);
  await expect(username).toHaveAttribute("autocorrect", "off");
  await expect(username).toHaveAttribute("autocomplete", "username");
  await submit.tap();
  await expect(error).toContainText("username is taken");
  await expect(username).toHaveAttribute("aria-invalid", "true");
  await expect(username).toHaveAccessibleDescription(/username is taken.*permanent/i);

  await name.fill("Avery");
  await username.fill("@SUNSET");
  await expect(error).toBeVisible();
  await username.pressSequentially("25");
  await expect(username).toHaveValue("sunset25");
  await expect(error).toHaveCount(0);
  await expect(username).not.toHaveAttribute("aria-invalid", "true");
  await expect(username).toHaveAccessibleDescription(/permanent/i);
  await page.setViewportSize({ width: 320, height: 610 });
  await expect(submit).toBeInViewport({ ratio: 1 });
  expect(state.attempts).toEqual([{ username: "sunset", displayName: "Avery Bell" }]);
  await submit.tap();
  await expect(page).toHaveURL("/activity/");
  expect(state.attempts).toHaveLength(2);
  expect(state.attempts[1]).toEqual({ username: "sunset25", displayName: "Avery" });
});

test("sign-in and reset clear credential feedback when the affected input changes", async ({ page }) => {
  const state = await mockAuth(page);
  state.rejectWith = "INVALID_LOGIN_CREDENTIALS";
  await page.goto("/auth/");
  const email = page.getByLabel("Email address");
  const password = page.getByLabel("Password", { exact: true });
  const error = page.locator("form").getByRole("alert");
  await email.fill(viewer.email);
  await expect(email).toHaveAttribute("autocorrect", "off");
  await expect(password).toHaveAttribute("autocomplete", "current-password");
  await password.fill("example-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).tap();
  await expect(email).toHaveAccessibleDescription(/email or password is incorrect/);
  await expect(password).toHaveAccessibleDescription(/email or password is incorrect/);
  await password.fill("changed-password");
  await expect(error).toHaveCount(0);
  await expect(email).not.toHaveAttribute("aria-invalid", "true");

  state.rejectWith = "INVALID_EMAIL";
  await page.getByRole("button", { name: "Forgot password?" }).tap();
  await page.getByRole("button", { name: "Send reset link" }).tap();
  await expect(email).toHaveAccessibleDescription(/valid email address/);
  await email.fill("another@example.test");
  await expect(error).toHaveCount(0);
  state.rejectWith = "";
  await page.getByRole("button", { name: "Send reset link" }).tap();
  await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();
});

test("sign-up keeps field guidance and avoids attributing rate limits to a field", async ({ page }) => {
  const state = await mockAuth(page);
  await page.goto("/auth/?mode=signup");
  const email = page.getByLabel("Email address");
  const password = page.getByLabel("Password", { exact: true });
  const submit = page.getByRole("button", { name: "Create account" });
  const error = page.locator("form").getByRole("alert");
  await email.fill(viewer.email);
  await expect(password).toHaveAttribute("autocomplete", "new-password");
  await password.fill("example-password");
  state.rejectWith = "EMAIL_EXISTS";
  await submit.tap();
  await expect(email).toHaveAccessibleDescription(/already has an account/);
  await password.fill("changed-password");
  await expect(error).toBeVisible();
  await email.fill("another@example.test");
  await expect(error).toHaveCount(0);
  state.rejectWith = "WEAK_PASSWORD";
  await submit.tap();
  await expect(password).toHaveAccessibleDescription(/longer password.*at least 8/);
  await password.fill("changed-password-2");
  await expect(error).toHaveCount(0);
  await expect(password).toHaveAccessibleDescription("Use at least 8 characters.");
  state.rejectWith = "TOO_MANY_ATTEMPTS_TRY_LATER";
  await submit.tap();
  await expect(error).toContainText("Too many attempts");
  await expect(email).not.toHaveAttribute("aria-invalid", "true");
  await expect(password).not.toHaveAttribute("aria-invalid", "true");
});
