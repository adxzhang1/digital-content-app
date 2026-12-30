import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, isCancelledError } from "@tanstack/react-query";
import { clearSessionCache } from "../src/features/auth/session-cache.ts";

test("an identity change releases private query and mutation data, including Studio", async () => {
  const client = new QueryClient();
  const publicProfile = ["profile", "mira"];
  client.setQueryData(publicProfile, { profileId: "p-mira" });
  for (const key of [
    ["account", "uid"], ["profile", "owner"], ["studio-insights", "creator"],
    ["studio-drafts", "creator"], ["processing", "creator", "upload"],
    ["post-detail", "mira", "post", "user"], ["profile-posts", "mira", "pages", "user"],
    ["profile-subscription", "creator", "user"], ["subscriptions", "user"],
    ["feed", "user"], ["social", "user"], ["billing", "offer", "user"], ["memberships", "user"],
    ["activity", "user"], ["support", "user"], ["orbits", "user"], ["new-private-feature", "user"],
  ]) client.setQueryData(key, { userId: "user", caption: "Private" });
  const cache = client.getMutationCache();
  await cache.build(client, { mutationFn: async () => true }).execute("Private comment");
  clearSessionCache(client);
  assert.deepEqual(client.getQueryCache().getAll().map(query => query.queryKey), [publicProfile]);
  assert.equal(cache.getAll().length, 0);
});

test("an old response cannot overwrite the next sign-in's data in the same tab", async () => {
  const client = new QueryClient();
  const key = ["studio-insights", "creator"];
  let respond;
  let signal;
  const request = client.fetchQuery({
    queryKey: key,
    queryFn: context => {
      signal = context.signal;
      return new Promise(resolve => { respond = resolve; });
    },
  });
  clearSessionCache(client);
  assert.equal(signal.aborted, true);
  client.setQueryData(key, "current");
  respond("previous");
  await assert.rejects(request, isCancelledError);
  assert.equal(client.getQueryData(key), "current");
});
