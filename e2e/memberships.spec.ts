import { test, expect, type Page } from "@playwright/test";
import { cors, login, mockIdentity, viewer } from "./mock-identity";

const creator = {
  profileId: "p-creator",
  username: "moonlight",
  displayName: "Moonlight",
  bio: "Behind the scenes",
  counts: { posts: 0, likes: "0" },
};
const artist = { ...creator, profileId: "p-art", username: "photolab", displayName: "Photo lab" };
const membership = {
  ...creator,
  active: true,
  status: "active",
  currentPeriodEnd: 1893456000,
  cancelAtPeriodEnd: true,
};
const subscriptions = "/me/subscriptions/";
const profile = "/profiles/moonlight/";

async function mockServices(page: Page, baseURL?: string) {
  if (!baseURL) throw new Error("Set the Playwright baseURL to the local web server.");
  const appOrigin = new URL(baseURL).origin;
  const state = {
    following: true,
    followReads: 0,
    billingEnabled: true,
    checkoutPayload: null as unknown,
    paymentVerified: false,
    onboarded: true,
    emailVerified: true,
  };
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === appOrigin) return route.continue();
    if (url.hostname === "identitytoolkit.googleapis.com" || url.hostname === "securetoken.googleapis.com") {
      return mockIdentity(route, state.emailVerified);
    }
    if (["checkout.stripe.com", "billing.stripe.com", "connect.stripe.com"].includes(url.hostname)) {
      return route.fulfill({ contentType: "text/html", body: "<p>Hosted Stripe page</p>" });
    }
    const send = (json: unknown, status = 200) => route.fulfill({ status, json, headers: cors });
    if (request.method() === "OPTIONS") return send({});
    const plan = {
      enabled: state.billingEnabled,
      mode: state.billingEnabled ? "test" : null,
      amountCents: 500,
      currency: "usd",
      portalAvailable: state.billingEnabled,
    };
    switch (url.pathname) {
      case "/me":
        return send(state.onboarded
          ? { status: "ready", user: viewer }
          : { status: "needs_onboarding" });
      case "/me/onboarding":
        if (request.postDataJSON().username === "taken") return send({ code: "ONBOARDING_CONFLICT" }, 409);
        state.onboarded = true;
        return send({ user: viewer }, 201);
      case "/profiles/tester":
        return send({ profile: { ...creator, ...viewer } });
      case "/profiles/moonlight":
        return send({ profile: creator });
      case "/profiles/tester/posts":
      case "/public/profiles/moonlight/posts":
      case "/profiles/moonlight/posts":
        return send({ posts: [] });
      case "/subscriptions/profile/p-creator":
        if (request.method() === "GET") state.followReads++;
        else state.following = request.method() === "PUT";
        return send({ subscribed: state.following });
      case "/me/subscriptions":
        return send(url.searchParams.has("cursor")
          ? { profiles: [artist] }
          : { profiles: state.following ? [creator] : [], nextCursor: "p-art" });
      case "/me/memberships":
        if (url.searchParams.has("cursor")) {
          return send({
            ...plan,
            creatorStatus: "unlinked",
            platformFeePercent: 7.5,
            memberships: [{ ...membership, ...artist }, membership],
          });
        }
        return send({
          ...plan,
          platformFeePercent: state.billingEnabled ? 7.5 : null,
          creatorStatus: state.billingEnabled ? "unlinked" : "disabled",
          memberships: state.paymentVerified && url.searchParams.get("include") === creator.profileId
            ? [membership] : [],
          nextCursor: state.paymentVerified ? "p-creator" : undefined,
        });
      case "/billing/creators/p-creator":
        return send({ ...plan, available: state.billingEnabled, membership: null });
      case "/billing/checkout":
        state.checkoutPayload = request.postDataJSON();
        return send({ url: "https://checkout.stripe.com/mock" });
      case "/billing/portal":
        return send({ url: "https://billing.stripe.com/mock" });
      case "/billing/connect":
        return send({ url: "https://connect.stripe.com/mock" });
      default:
        // No external network traffic, even for new API endpoints.
        return route.abort();
    }
  });
  return state;
}

test("new account setup recovers from a username conflict and returns to a profile", async ({ page, baseURL }) => {
  const state = await mockServices(page, baseURL);
  state.onboarded = false;
  await page.goto("/auth/?mode=signup&next=" + encodeURIComponent(profile));
  await page.getByLabel("Email address").fill(viewer.email);
  await page.getByLabel("Password", { exact: true }).fill("example-password");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Display name").fill(viewer.displayName);
  await page.getByLabel("Username").fill("taken");
  await page.getByRole("button", { name: "Finish setup" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("username is taken");
  await page.getByLabel("Username").fill(viewer.username);
  await page.getByRole("button", { name: "Finish setup" }).click();
  await expect(page).toHaveURL(profile);
  await expect(page.getByRole("heading", { name: creator.displayName })).toBeVisible();
});

test("password reset preserves the return path, and following works without billing", async ({ page, baseURL }) => {
  const state = await mockServices(page, baseURL);
  state.billingEnabled = false;
  await page.goto(subscriptions);
  await page.getByRole("main").getByRole("link", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Forgot password?" }).click();
  await page.getByLabel("Email address").fill(viewer.email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByText("Check your inbox")).toBeVisible();
  await page.getByRole("button", { name: "Back to sign in" }).click();
  await page.getByLabel("Password", { exact: true }).fill("example-password");
  await page.getByRole("button", { name: "Show password" }).click();
  await page.getByRole("button", { name: "Hide password" }).click();
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(subscriptions);
  await expect(page.getByText(/Paid memberships aren’t available yet/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Manage billing" })).toHaveCount(0);
  await page.getByRole("button", { name: "Load more creators" }).click();
  await expect(page.getByText(artist.displayName)).toBeVisible();
  expect(state.followReads).toBe(0);
  await page.getByRole("searchbox").fill("moon");
  await expect(page.getByText(artist.displayName)).toHaveCount(0);
  await page.getByRole("button", { name: "Following", exact: true }).click();
  await expect(page.getByText("No matching creators.")).toBeVisible();
  expect(state.following).toBe(false);
  await page.goto(profile);
  await page.getByRole("button", { name: "Follow", exact: true }).click();
  await expect(page.getByRole("button", { name: "Following", exact: true })).toBeVisible();
  expect(state.following).toBe(true);
});

test("Checkout sends only a creator ID and waits for a server-confirmed entitlement", async ({ page, baseURL }) => {
  const state = await mockServices(page, baseURL);
  await login(page, profile);
  await page.getByRole("button", { name: /Join · \$5\/mo/ }).click();
  const dialog = page.getByRole("dialog", { name: "Join membership" });
  await expect(dialog.getByText("Stripe test mode")).toBeVisible();
  await dialog.getByRole("button", { name: "Continue to Stripe" }).click();
  await expect(page).toHaveURL("https://checkout.stripe.com/mock");
  expect(state.checkoutPayload).toEqual({ profileId: creator.profileId });
  await page.goto(subscriptions + "?checkout=success&profileId=" + creator.profileId);
  await expect(page.getByText(/Waiting for payment confirmation/)).toBeVisible();
  await expect(page.getByText(/Your membership is active/)).toHaveCount(0);
  state.paymentVerified = true;
  await expect(page.getByText(/Your membership is active/)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/^Ends /)).toBeVisible();
  await page.getByRole("button", { name: "Load more memberships" }).click();
  const paid = page.getByRole("region", { name: "Paid memberships" });
  await expect(paid.getByRole("link", { name: artist.displayName })).toBeVisible();
  await expect(paid.getByRole("link", { name: creator.displayName })).toHaveCount(1);
  await page.getByRole("button", { name: "Manage billing" }).click();
  await expect(page).toHaveURL("https://billing.stripe.com/mock");
});

test("creator payout setup opens a Stripe Connect session", async ({ page, baseURL }) => {
  await mockServices(page, baseURL);
  await login(page);
  await page.getByRole("button", { name: "Memberships" }).click();
  await expect(page.getByText(/platform fee is 7.5%/)).toBeVisible();
  await page.getByRole("button", { name: "Connect Stripe" }).click();
  await expect(page).toHaveURL("https://connect.stripe.com/mock");
});

test("unverified creators cannot start Stripe onboarding", async ({ page, baseURL }) => {
  const state = await mockServices(page, baseURL);
  state.emailVerified = false;
  await login(page);
  await page.getByRole("button", { name: "Memberships" }).click();
  await expect(page.getByText("Verify your email to connect Stripe.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect Stripe" })).toHaveCount(0);
});
