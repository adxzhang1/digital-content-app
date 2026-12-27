import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver, isCancelledError } from "@tanstack/react-query";
import {
  denyViewerPosts, PostAccessDenied, postDetailQueryKey, postsPageKey, revokePostAccess,
} from "../src/features/profile/post-cache.ts";
import { postHeadline } from "../src/features/profile/profile-data.ts";

const post = {
  postId: "crew", profileId: "creator", visibility: "FOLLOWERS", caption: "A private note",
  media: [{ url: "https://media.example.test/crew" }], liked: true, saved: true, commentCount: 3, likeCount: 7,
};
const pages = posts => ({ pages: [{ posts }], pageParams: [undefined] });
const feedKey = userId => ["feed", userId, false, "1", "revision"];
const detailKey = userId => [...postDetailQueryKey("mira", post.postId), userId];

test("a denied session drops its own private posts and cancels stale reads without replaying them", async () => {
  const client = new QueryClient();
  const activeKey = feedKey("alice");
  for (const viewer of ["alice", "bob", null]) {
    client.setQueryData(feedKey(viewer), pages([post]));
    client.setQueryData(postsPageKey("mira", viewer), pages([post]));
    client.setQueryData(detailKey(viewer), post);
  }
  const observer = new QueryObserver(client, { queryKey: activeKey, staleTime: Infinity });
  const stop = observer.subscribe(() => {});
  let resolve, calls = 0;
  const read = client.fetchQuery({
    queryKey: activeKey,
    queryFn: () => new Promise(finish => { calls++; resolve = finish; }),
  });
  denyViewerPosts(client, "alice", new PostAccessDenied());
  resolve(pages([post]));
  await assert.rejects(read, isCancelledError);
  assert.equal(calls, 1);
  assert.ok(observer.getCurrentResult().error instanceof PostAccessDenied);
  assert.equal(observer.getCurrentResult().data, undefined);
  assert.equal(client.getQueryData(postsPageKey("mira", "alice")), undefined);
  assert.equal(client.getQueryData(detailKey("alice")), undefined);
  for (const viewer of ["bob", null]) {
    assert.deepEqual(client.getQueryData(feedKey(viewer)), pages([post]));
    assert.deepEqual(client.getQueryData(postsPageKey("mira", viewer)), pages([post]));
    assert.deepEqual(client.getQueryData(detailKey(viewer)), post);
  }
  stop();
});

test("locked headlines only use an explicit public preview, including on access loss", () => {
  const privatePost = { ...post, publicPreview: "A screen-printing tutorial" };
  assert.equal(postHeadline(privatePost), post.caption);
  assert.equal(postHeadline({ ...privatePost, locked: true }), privatePost.publicPreview);
  assert.equal(postHeadline({ ...privatePost, locked: true, visibility: "SIGNED_IN" }), "");
  assert.equal(postHeadline({ ...post, locked: true }), "");
  const client = new QueryClient();
  client.setQueryData(feedKey("alice"), pages([privatePost, { ...privatePost, postId: "another" }]));
  revokePostAccess(client, "mira", "alice", {
    kind: "locked", postId: post.postId, profileId: post.profileId, visibility: post.visibility,
  });
  const [cleared, neighbor] = client.getQueryData(feedKey("alice")).pages[0].posts;
  assert.equal(postHeadline(cleared), "");
  assert.equal(postHeadline(neighbor), privatePost.publicPreview);
  assert.equal(neighbor.caption, "");
});

test("unfollow redacts only the viewer’s affected account, creator and audience", () => {
  const client = new QueryClient();
  const unaffected = [
    { ...post, postId: "public", visibility: "PUBLIC" },
    { ...post, postId: "paid", visibility: "MEMBERS" },
    { ...post, postId: "other", profileId: "someone-else" },
  ];
  const data = pages([post, ...unaffected]);
  for (const user of ["alice", "bob"]) {
    client.setQueryData(feedKey(user), data);
    client.setQueryData(detailKey(user), post);
    client.setQueryData(["social", user, "saved"], { pages: [] });
  }
  revokePostAccess(client, "mira", "alice", { kind: "unfollow", profileId: "creator" });
  const [redacted, ...others] = client.getQueryData(feedKey("alice")).pages[0].posts;
  assert.equal(redacted.locked, true);
  assert.equal(redacted.caption, "");
  assert.deepEqual(redacted.media, []);
  assert.deepEqual(client.getQueryData(detailKey("alice")), redacted);
  assert.deepEqual(others, unaffected);
  assert.equal(client.getQueryData(["social", "alice", "saved"]), undefined);
  assert.deepEqual(client.getQueryData(["social", "bob", "saved"]), { pages: [] });
  assert.deepEqual(client.getQueryData(feedKey("bob")), data);
  assert.deepEqual(client.getQueryData(detailKey("bob")), post);
});

test("an in-flight profile refresh cannot revive a rejected thumbnail", async () => {
  const client = new QueryClient();
  const key = postsPageKey("mira", "alice");
  const data = pages([{ ...post, thumbnail: post.media[0] }]);
  client.setQueryData(key, data);
  let finish;
  const pending = client.fetchQuery({
    queryKey: key,
    queryFn: () => new Promise(resolve => { finish = resolve; }),
  });
  revokePostAccess(client, "mira", "alice", {
    kind: "locked", postId: post.postId, profileId: post.profileId, visibility: "MEMBERS",
  });
  finish(data);
  await pending;
  const current = client.getQueryData(key).pages[0].posts[0];
  assert.equal(current.locked, true);
  assert.equal(current.visibility, "MEMBERS");
  assert.equal(current.thumbnail, null);
});
