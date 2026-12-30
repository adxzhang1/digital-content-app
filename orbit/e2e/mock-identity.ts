import { expect, type Page, type Route } from "@playwright/test";

export const viewer = {
  userId: "u-test",
  profileId: "p-test",
  username: "tester",
  displayName: "Orbit fan",
  email: "viewer@example.test",
};

const identity = {
  localId: "test-viewer",
  email: viewer.email,
  displayName: viewer.displayName,
  emailVerified: true,
  createdAt: "1234567890000",
  lastLoginAt: "1234567890000",
  providerUserInfo: [{ providerId: "password", email: viewer.email, rawId: viewer.email }],
};

export const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "*",
};

// Exercise the Firebase browser SDK without contacting a Firebase project.
export async function mockIdentity(route: Route, emailVerified = true) {
  const path = new URL(route.request().url()).pathname;
  const send = (json: unknown) => route.fulfill({ headers: cors, json });
  if (route.request().method() === "OPTIONS") return send({});
  if (path === "/v1/token") return send({
    access_token: "refreshed-id-token",
    refresh_token: "mock-refresh-token",
    expires_in: "3600",
  });
  if (path.endsWith("accounts:lookup")) return send({ users: [{ ...identity, emailVerified }] });
  if (path.endsWith("accounts:sendOobCode")) return send({ email: viewer.email });
  if (path.endsWith("accounts:signInWithPassword") || path.endsWith("accounts:signUp")) {
    return send({
      ...identity,
      emailVerified,
      idToken: "mock-id-token",
      refreshToken: "mock-refresh-token",
      expiresIn: "3600",
    });
  }
  return route.abort();
}

export async function login(page: Page, path = "/me/") {
  await page.goto("/auth/?next=" + encodeURIComponent(path));
  await page.getByLabel("Email address").fill(viewer.email);
  await page.getByLabel("Password", { exact: true }).fill("example-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(path);
}
