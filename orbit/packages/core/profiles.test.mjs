import assert from "node:assert/strict";
import test from "node:test";
import { usernamePattern, usernamePrefixPattern } from "./profiles.ts";

test("handles follow onboarding rules", () => {
  for (const value of ["a-b2", "a".repeat(32)])
    assert.ok(usernamePattern.test(value));
  for (const value of ["abc", "-name", "name-", "foo_bar", "a".repeat(33)])
    assert.ok(!usernamePattern.test(value));
});

test("searches accept partial handles, including an unfinished hyphen", () => {
  for (const value of ["a-", "ab", "artist-", "a".repeat(32)])
    assert.ok(usernamePrefixPattern.test(value));
  for (const value of ["a", "-name", "ABC", "foo_bar", "a".repeat(33)])
    assert.ok(!usernamePrefixPattern.test(value));
});
