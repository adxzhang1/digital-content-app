import assert from "node:assert/strict";
import test from "node:test";
import {
  authDestination,
  authMessage,
  usernamePattern,
} from "../src/features/auth/flow.ts";

test("auth only returns to known app routes", () => {
  for (const path of [
    "/me/subscriptions",
    "/profiles/artist-2",
    "/profiles/artist/posts/post_123",
  ]) {
    assert.equal(authDestination(path), path);
  }
  for (const path of [
    null,
    "javascript:alert(1)",
    "//example.org",
    "/auth",
    "/profiles/../posts/x",
    "/profiles/test%2Ffoo",
  ]) {
    assert.equal(authDestination(path), "/me");
  }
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
