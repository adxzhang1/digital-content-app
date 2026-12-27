import assert from "node:assert/strict";
import test from "node:test";
import {
  authDestination,
  authMessage,
  navigationSignInLink,
  signInLink,
  usernamePattern,
} from "../src/features/auth/flow.ts";

test("auth only returns to known app routes", () => {
  for (const path of [
    "/",
    "/?tab=following",
    "/?post=orbit-skyline-01",
    "/saved/",
    "/activity/",
    "/moderation/",
    "/help/",
    "/help/?category=CLOSURE",
    "/help/?category=BILLING",
    "/orbits/",
    "/?orbit=3",
    "/me/",
    "/me/?create=1",
    "/explore/",
    "/me/subscriptions",
    "/me/subscriptions/",
    "/profiles/artist-2",
    "/profiles/artist-2/",
    "/profiles/artist/posts/post_123",
    "/profiles/artist/posts/post_123/",
  ]) {
    assert.equal(authDestination(path), path);
    assert.equal(signInLink(path), "/auth/?next=" + encodeURIComponent(path));
  }
  for (const path of [
    null,
    "javascript:alert(1)",
    "//example.org",
    "/auth",
    "/profiles/../posts/x",
    "/profiles/test%2Ffoo",
    "/profiles/artist/posts/x?url=unsafe",
    "/me/subscriptions/?checkout=success",
    "/?post=1&next=https://example.org",
    "/\\example.org",
    "/saved//",
    "/help/?category=UI",
    "/help/?category=ACCOUNT&redirect=outside",
    "/help/?message=personal",
    "/me/#other",
    "/moderation/?caseId=private",
    "/moderation/decisions/",
    "/?tab=following\n",
  ]) {
    assert.equal(authDestination(path), "/me");
  }
});
test("both navigation links preserve known page modes and discard private or unknown parameters", () => {
  for (const path of [
    "/?tab=following", "/?orbit=sunset", "/?post=orbit-motion", "/me/?create=1", "/about/",
    "/help/?category=APPEAL", "/explore/?creator=miareyes", "/explore/?topic=Music&view=creators",
    "/profiles/artist-2/", "/orbits/?add=artist-2", "/activity/?notices=1",
  ]) {
    const [pathname, query = ""] = path.split("?");
    assert.equal(navigationSignInLink(pathname, query), "/auth/?next=" + encodeURIComponent(path));
  }
  for (const path of [
    "/help/?message=private", "/explore/?q=private", "/moderation/?caseId=private",
    "/?tab=following&post=fake", "/me/subscriptions/?checkout=success", "/?orbit=123",
    "/profiles/artist-2/?next=//outside.invalid", "/explore/?topic=unknown",
  ]) {
    const [pathname, query] = path.split("?");
    assert.equal(navigationSignInLink(pathname, query), signInLink(pathname));
  }
  assert.equal(navigationSignInLink("/auth/", "next=%2Fhelp%2F%3Fcategory%3DAPPEAL"), signInLink("/help/?category=APPEAL"));
  assert.equal(navigationSignInLink("/auth/", "next=//outside.invalid"), signInLink("/me"));
});

test("handles follow onboarding rules", () => {
  for (const value of ["a-b2", "a".repeat(32)])
    assert.ok(usernamePattern.test(value));
  for (const value of ["abc", "-name", "name-", "foo_bar", "a".repeat(33)])
    assert.ok(!usernamePattern.test(value));
});
test("credentials errors don't distinguish unknown accounts", () => {
  assert.equal(
    authMessage({ code: "auth/user-not-found" }),
    authMessage({ code: "auth/wrong-password" }),
  );
});
