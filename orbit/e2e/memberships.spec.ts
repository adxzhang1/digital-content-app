import { test, expect, type Locator, type Page } from "./local-test";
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
    account: viewer,
    emailVerified: true,
    portalRequests: [] as string[],
    hostedPages: [] as string[],
  };
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === appOrigin) return route.continue();
    const send = (json: unknown, status = 200) => route.fulfill({ status, json, headers: cors });
    if (request.method() === "OPTIONS") return send({});
    if (state.account !== viewer && url.hostname === "identitytoolkit.googleapis.com") {
      const user = { localId: "second-viewer", email: state.account.email, emailVerified: true };
      if (url.pathname.endsWith("accounts:lookup")) return send({ users: [user] });
      if (url.pathname.endsWith("accounts:signInWithPassword")) {
        return send({ ...user, idToken: "second-id-token", refreshToken: "second-refresh", expiresIn: "3600" });
      }
    }
    if (url.hostname === "identitytoolkit.googleapis.com" || url.hostname === "securetoken.googleapis.com") {
      return mockIdentity(route, state.emailVerified);
    }
    if (["checkout.stripe.com", "billing.stripe.com", "connect.stripe.com"].includes(url.hostname)) {
      state.hostedPages.push(url.hostname);
      return route.fulfill({ contentType: "text/html", body: "<p>Hosted Stripe page</p>" });
    }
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
          ? { status: "ready", user: state.account }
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
        state.portalRequests.push(request.headers().authorization);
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

// Hold a parsed response after fetch has already succeeded. Aborting the
// transport alone cannot prevent this result reaching the redirect handler.
async function holdBillingLink(page: Page, button: Locator) {
  await page.evaluate(() => {
    const original = window.fetch;
    window.fetch = async (...args) => {
      const response = await original(...args);
      const options = args[1];
      if (options?.method === "POST" && new URL(response.url).pathname.startsWith("/billing/")) {
        window.fetch = original;
        const parse = response.json.bind(response);
        response.json = async () => {
          const result = await parse();
          document.documentElement.dataset.billingLink = "held";
          await new Promise(resolve => window.addEventListener("release-link", resolve, { once: true }));
          document.documentElement.dataset.billingLink = options.signal?.aborted ? "aborted" : "active";
          return result;
        };
      }
      return response;
    };
  });
  await button.click();
  await expect(page.locator("html")).toHaveAttribute("data-billing-link", "held");
  return async () => {
    await page.evaluate(() => {
      window.dispatchEvent(new Event("release-link"));
      return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await expect(page.locator("html")).toHaveAttribute("data-billing-link", "aborted");
  };
}

test("closing and reopening Checkout discards a link from the old dialog", async ({ page, baseURL }) => {
  const state = await mockServices(page, baseURL);
  await login(page, profile);
  const join = page.getByRole("button", { name: /Join · \$5\/mo/ });
  await join.click();
  const pay = page.getByRole("button", { name: "Continue to Stripe" });
  const release = await holdBillingLink(page, pay);
  await page.getByRole("button", { name: "Close join membership" }).click();
  await join.click();
  await release();
  await expect(pay).toBeEnabled();
  expect(state.hostedPages).toEqual([]);
  await pay.click();
  await expect(page).toHaveURL("https://checkout.stripe.com/mock");
});

test("leaving the Studio membership tab discards an outstanding Connect link", async ({ page, baseURL }) => {
  const state = await mockServices(page, baseURL);
  await login(page);
  const tabs = page.getByRole("group", { name: "Studio sections" });
  await tabs.getByRole("button", { name: "Memberships" }).click();
  const connect = page.getByRole("button", { name: "Connect Stripe" });
  const release = await holdBillingLink(page, connect);
  await tabs.getByRole("button", { name: "Posts", exact: true }).click();
  await tabs.getByRole("button", { name: "Memberships" }).click();
  await release();
  await expect(connect).toBeEnabled();
  expect(state.hostedPages).toEqual([]);
});

test("leaving a pending portal link for a menu allows a fresh click on return", async ({ page, baseURL }) => {
  const state = await mockServices(page, baseURL);
  await login(page, subscriptions);
  const portal = page.getByRole("button", { name: "Manage billing" });
  const release = await holdBillingLink(page, portal);
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Close more on orbit" }).click();
  await expect(portal).toBeEnabled();
  await release();
  expect(state.hostedPages).toEqual([]);
  await portal.click();
  await expect(page).toHaveURL("https://billing.stripe.com/mock");
});

test("an offline portal click cannot open Stripe on reconnect", async ({ page, baseURL }) => {
  const state = await mockServices(page, baseURL);
  await login(page, subscriptions);
  const portal = page.getByRole("button", { name: "Manage billing" });
  await expect(portal).toBeEnabled();
  await page.context().setOffline(true);
  await portal.click();
  await expect(page.getByText(/You’re offline/)).toBeVisible();
  await page.context().setOffline(false);
  await expect(portal).toBeEnabled();
  expect(state.portalRequests).toHaveLength(0);
  await portal.click();
  await expect(page).toHaveURL("https://billing.stripe.com/mock");
  expect(state.portalRequests).toHaveLength(1);
});

test("a portal link cannot cross a sign-out and account change in another tab", async ({ page, baseURL }) => {
  const state = await mockServices(page, baseURL);
  await login(page, subscriptions);
  const other = await page.context().newPage();
  const session = await mockServices(other, baseURL);
  await other.goto(subscriptions);
  await expect(other.getByRole("button", { name: "Manage billing" })).toBeEnabled();
  await page.bringToFront();
  const portal = page.getByRole("button", { name: "Manage billing" });
  const release = await holdBillingLink(page, portal);
  await other.getByRole("button", { name: "More", exact: true }).click();
  await other.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("main").getByRole("link", { name: "Sign in" })).toBeVisible();
  session.account = state.account = {
    userId: "u-second", profileId: "p-second", username: "second",
    email: "second@example.test", displayName: "Second member",
  };
  await other.goto("/auth/?next=" + encodeURIComponent(subscriptions));
  await other.getByLabel("Email address").fill(session.account.email);
  await other.getByLabel("Password", { exact: true }).fill("second-test-password");
  await other.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(other).toHaveURL(subscriptions);
  await page.bringToFront();
  await expect(page.getByText("@second", { exact: true })).toBeVisible();
  await release();
  await expect(page).toHaveURL(subscriptions);
  expect(state.hostedPages).toEqual([]);
  await expect(portal).toBeEnabled();
  await portal.click();
  await expect(page).toHaveURL("https://billing.stripe.com/mock");
  expect(state.portalRequests).toEqual(["Bearer mock-id-token", "Bearer second-id-token"]);
});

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

test("guest follows open from More and can be removed without signing in", async ({ page, baseURL }) => {
  await mockServices(page, baseURL);
  await page.setViewportSize({ width: 390, height: 844 });
  const original = "/explore/?creator=miareyes";
  await page.goto(original);
  await page.getByRole("button", { name: "Follow", exact: true }).click();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: "Following & memberships" }).click();
  const list = page.getByRole("region", { name: "Orbit Originals" });
  const mia = list.getByRole("link", { name: /Mia Reyes/ });
  await expect(list).toContainText("Anyone using this browser can see guest follows");
  await expect(mia).toBeInViewport({ ratio: 1 });
  await expect(list.getByRole("link", { name: "Open Following" })).toHaveAttribute("href", "/?tab=following");
  await mia.click();
  await expect(page).toHaveURL(original);
  await expect(page.getByRole("heading", { name: "Mia Reyes" })).toBeVisible();
  await page.goBack();
  await list.getByRole("button", { name: "Unfollow @miareyes" }).click();
  await expect(list.getByRole("link", { name: "Explore Originals" })).toHaveAttribute("href", "/explore/?view=creators");
  await page.reload();
  await expect(list).toContainText("Follow an Original");
  await expect(mia).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("link", { name: "Sign in" })).toBeVisible();
});

test("browser follows stay separate from the account list and hidden until auth resolves", async ({ page, baseURL }) => {
  const state = await mockServices(page, baseURL);
  const writes: string[] = [];
  page.on("request", request => {
    if (request.url().includes("/subscriptions/profile/") && request.method() !== "GET") writes.push(request.url());
  });
  await page.goto(subscriptions);
  await page.evaluate(id => {
    localStorage.setItem("orbit:editorial:v1:guest", JSON.stringify({ "orbit-miareyes": { saved: true } }));
    localStorage.setItem("orbit:editorial:v1:" + id, JSON.stringify({
      "orbit-renaoki": { saved: true }, "orbit-1": { saved: true },
    }));
  }, viewer.userId);
  await login(page, subscriptions);
  const list = page.getByRole("region", { name: "Orbit Originals" });
  const account = page.getByRole("region", { name: "Following", exact: true });
  await expect(account).toContainText("Moonlight");
  await expect(list).toContainText("This list stays in this browser for @tester");
  await expect(list).toContainText("Ren Aoki");
  await expect(list).not.toContainText("Mia Reyes");

  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/me", async route => {
    if (route.request().method() === "GET") await pending;
    await route.fallback();
  });
  await Promise.all([
    page.waitForRequest(request => request.method() === "GET" && new URL(request.url()).pathname === "/me"),
    page.reload({ waitUntil: "domcontentloaded" }),
  ]);
  await expect(page.getByText("Checking your account…")).toBeVisible();
  await expect(list).toHaveCount(0);
  state.onboarded = false;
  release();
  await expect(page.getByRole("link", { name: "Continue to account" })).toBeVisible();
  await expect(list).toHaveCount(0);
  state.onboarded = true;
  await page.reload();
  await list.getByRole("button", { name: "Unfollow @renaoki" }).click();
  await expect(list).toContainText("Follow an Original");
  await expect(account).toContainText("Moonlight");
  expect(state.following).toBe(true);
  expect(writes).toEqual([]);
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/");
  await page.goto(subscriptions);
  await expect(list).toContainText("Mia Reyes");
  await expect(account).toHaveCount(0);
});

test("mobile memberships puts real follows before empty Originals and preserves checkout warnings", async ({ page, baseURL }) => {
  const state = await mockServices(page, baseURL);
  state.billingEnabled = false;
  await page.route("**/me/subscriptions", route => route.request().method() === "GET"
    ? route.fulfill({ headers: cors, json: { profiles: [creator, artist] } })
    : route.fallback());
  await page.setViewportSize({ width: 390, height: 650 });
  await login(page, subscriptions);
  const follows = page.getByRole("region", { name: "Following", exact: true });
  const originals = page.getByRole("region", { name: "Orbit Originals" });
  await expect(page.getByText(/Paid memberships aren’t available yet/)).toBeVisible();
  await expect(follows.getByRole("button", { name: "Following", exact: true })).toHaveCount(2);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 650 });
    const second = (await follows.getByText(artist.displayName).boundingBox())!;
    const nav = (await page.getByRole("navigation", { name: "Mobile" }).boundingBox())!;
    expect(second.y + second.height).toBeLessThan(nav.y);
    expect(second.y + second.height).toBeLessThan((await originals.boundingBox())!.y);
  }
  await page.evaluate(id => {
    localStorage.setItem("orbit:editorial:v1:" + id, JSON.stringify({ "orbit-miareyes": { saved: true } }));
    window.dispatchEvent(new Event("orbit:editorial-change"));
  }, viewer.userId);
  await expect(originals.getByText("Mia Reyes")).toBeInViewport();
  expect((await originals.boundingBox())!.y).toBeLessThan((await follows.boundingBox())!.y);
  await page.goto(subscriptions + "?checkout=success&profileId=" + creator.profileId);
  await expect(page.getByText(/Check your Stripe receipt/)).toBeInViewport();
  await expect(page.getByRole("link", { name: "Get billing help" })).toBeInViewport();
});

test.describe("Following filter", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 650 } });

  test("one clear control restores matches with or without the software keyboard", async ({ page, baseURL }) => {
    const state = await mockServices(page, baseURL);
    state.billingEnabled = false;
    await login(page, subscriptions);
    await page.getByRole("button", { name: "Load more creators" }).tap();
    const field = page.getByRole("searchbox", { name: "Filter creators you follow" });
    const clear = page.getByRole("button", { name: "Clear filter", exact: true });
    const rows = page.getByRole("button", { name: "Following", exact: true });
    await expect(rows).toHaveCount(2);
    await expect(clear).toHaveCount(0);
    await field.fill("moon");
    await expect(rows).toHaveCount(1);
    await page.evaluate(() => {
      const viewport = window.visualViewport!;
      Object.defineProperty(viewport, "height", { value: 330, configurable: true });
      viewport.dispatchEvent(new Event("resize"));
    });
    await expect.poll(() => clear.evaluate(button => {
      const box = button.getBoundingClientRect();
      const input = document.querySelector("input[type=search]")!.getBoundingClientRect();
      return box.width >= 44 && box.height >= 44 && box.left >= input.right &&
        Math.abs(input.top - box.top) < 1 && box.bottom <= window.visualViewport!.height - 48;
    })).toBe(true);
    await clear.tap();
    await expect(field).toHaveValue("");
    await expect(field).toBeFocused();
    await expect(rows).toHaveCount(2);
    await field.fill("@photolab");
    await field.blur();
    await page.evaluate(() => {
      const viewport = window.visualViewport!;
      Reflect.deleteProperty(viewport, "height");
      viewport.dispatchEvent(new Event("resize"));
    });
    await expect(rows).toHaveCount(1);
    await clear.tap();
    await expect(field).not.toBeFocused();
    await expect(rows).toHaveCount(2);
    await expect(clear).toHaveCount(0);
    await field.fill("no matches");
    await field.press("Tab");
    await expect(clear).toBeFocused();
    await clear.press("Enter");
    await expect(field).toBeFocused();
    await expect(rows).toHaveCount(2);
    expect(state.followReads).toBe(0);
  });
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
  await expect(page.getByRole("status").filter({ hasText: "Unfollowed @moonlight." })).toBeVisible();
  await page.getByRole("button", { name: "Clear filter" }).click();
  await expect(page.getByRole("searchbox")).toHaveValue("");
  await expect(page.getByText(artist.displayName)).toBeVisible();
  await expect(page.getByText("Unfollowed @moonlight.")).toBeVisible();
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
