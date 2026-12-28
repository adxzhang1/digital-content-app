import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver, isCancelledError } from "@tanstack/react-query";
import {
  denyViewerPosts, PostAccessDenied, postDetailQueryKey, postsPageKey, restoreCheckedPost, revokePostAccess,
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

test("a membership lock redacts both grants until an independent follow is confirmed", () => {
  const client = new QueryClient();
  const members = { ...post, postId: "paid", visibility: "MEMBERS" };
  const free = { ...post, postId: "public", visibility: "PUBLIC" };
  const other = { ...post, postId: "unrelated", profileId: "elsewhere" };
  const key = feedKey("alice");
  const grid = postsPageKey("mira", "alice");
  client.setQueryData(key, pages([members, post, free, other]));
  client.setQueryData(grid, pages([{ ...post, thumbnail: post.media[0] }]));
  client.setQueryData(detailKey("alice"), post);
  revokePostAccess(client, "mira", "alice", {
    kind: "locked", profileId: "creator", postId: "paid", visibility: "MEMBERS", publicPreview: "Paid",
  });
  const records = () => client.getQueryData(key).pages[0].posts;
  const [locked, provisional, ...others] = records();
  assert.equal(locked.publicPreview, "Paid");
  assert.equal(locked.visibility, "MEMBERS");
  assert.equal(locked.locked, true);
  assert.equal(provisional.visibility, "FOLLOWERS");
  assert.equal(provisional.checkFollowerAccess, true);
  assert.equal(provisional.caption, "");
  assert.deepEqual(provisional.media, []);
  assert.deepEqual(others, [free, other]);
  assert.equal(client.getQueryData(grid).pages[0].posts[0].thumbnail, null);
  assert.equal(client.getQueryData(detailKey("alice")).locked, true);
  assert.equal(client.getQueryState(detailKey("alice")).isInvalidated, true);
  restoreCheckedPost(client, "mira", "alice", { ...post, caption: "New", media: [{ url: "renewed" }] });
  assert.equal(records()[1].caption, "New");
  assert.deepEqual(records()[1].media, [{ url: "renewed" }]);
  assert.equal(records()[1].locked, false);
  assert.deepEqual(records()[0], locked);
});

test("a followers lock rules out paid access and cannot be reversed by a late follower response", () => {
  const client = new QueryClient();
  const key = feedKey("alice");
  client.setQueryData(key, pages([post, { ...post, postId: "paid", visibility: "MEMBERS" }]));
  revokePostAccess(client, "mira", "alice", {
    kind: "locked", profileId: "creator", postId: post.postId, visibility: "FOLLOWERS",
  });
  restoreCheckedPost(client, "mira", "alice", post);
  const rows = client.getQueryData(key).pages[0].posts;
  assert.deepEqual(rows.map(row => row.visibility), ["FOLLOWERS", "MEMBERS"]);
  assert.ok(rows.every(row => row.locked && !row.checkFollowerAccess && !row.caption && !row.media.length));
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

test("a denied discussion cancels the older detail and rechecks only the matching post and viewer", async () => {
  const client = new QueryClient();
  const key = detailKey("alice");
  const grid = postsPageKey("mira", "alice");
  const old = { ...post, visibility: "MEMBERS", publicPreview: "Retired line" };
  const neighbor = { ...old, postId: "next" };
  const list = pages([old, neighbor]);
  for (const viewer of ["alice", "bob"]) {
    client.setQueryData(detailKey(viewer), old);
    client.setQueryData(feedKey(viewer), list);
  }
  client.setQueryData(grid, pages([{ ...old, thumbnail: old.media[0] }]));
  const requests = [];
  const observer = new QueryObserver(client, {
    queryKey: key, staleTime: Infinity,
    queryFn: ({ signal }) => new Promise(resolve => requests.push({ signal, resolve })),
  });
  const stop = observer.subscribe(() => {});
  const pending = observer.refetch();
  revokePostAccess(client, "mira", "alice", { kind: "recheck", postId: post.postId });
  assert.equal(requests.length, 2);
  assert.ok(requests[0].signal.aborted);
  requests[0].resolve(old);
  await pending;
  const current = () => client.getQueryData(feedKey("alice")).pages[0].posts;
  const [redacted, other] = current();
  assert.equal(redacted.locked, true);
  assert.equal(redacted.caption, "");
  assert.equal(redacted.publicPreview, undefined);
  assert.deepEqual(redacted.media, []);
  assert.deepEqual(client.getQueryData(key), redacted);
  assert.equal(client.getQueryData(grid).pages[0].posts[0].thumbnail, null);
  assert.deepEqual(other, neighbor);
  assert.deepEqual(client.getQueryData(detailKey("bob")), old);
  assert.deepEqual(client.getQueryData(feedKey("bob")), list);
  const fresh = { ...old, publicPreview: undefined, caption: "Renewed", media: [{ url: "fresh" }] };
  restoreCheckedPost(client, "mira", "alice", fresh);
  requests[1].resolve(fresh);
  assert.equal(current()[0].locked, false);
  assert.equal(current()[0].caption, "Renewed");
  assert.deepEqual(current()[0].media, fresh.media);
  assert.deepEqual(client.getQueryData(grid).pages[0].posts[0].thumbnail, fresh.media[0]);
  stop();
});
