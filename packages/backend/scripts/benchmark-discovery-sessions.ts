import assert from "node:assert/strict";
import { mock } from "node:test";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { nextFeedCursor, type FeedPosition } from "../../../apps/web/src/features/discover/feed-cursor.js";
import { handler } from "../src/handlers/get-feed.js";
import {
  SyntheticStore, idNumber, mockDiscoveryClients, postId, profileId, visibility
} from "./discovery-fixture.js";

const range = (start: number, count: number) => Array.from({ length: count }, (_, i) => start + i);
const broadcasters = range(0, 96).map(i => i * 1000);
const legacy = new Set(range(201, 12));
const target = 48;

// Four posts from prolific accounts per one occasional post. Among 120,000
// profiles, every thousandth publishes 7,992 times and all others twice.
// Permute the prolific authors, and visit each occasional author in reverse
// key order each round to expose biases from paging follows in key order.
const authors = new Uint32Array(119_880 * 2 * 5);
for (let rank = 0; rank < authors.length; rank++) {
  const tick = Math.floor(rank / 5);
  if (rank % 5 === 4) {
    const offset = tick % 119_880;
    authors[rank] = 119_999 - offset - Math.floor(offset / 999);
  } else {
    const position = 4 * tick + rank % 5;
    authors[rank] = ((position * 37 + 31) % 120) * 1000;
  }
}
assert.equal(new Set(authors).size, 120_000);
const store = new SyntheticStore({ authors, legacy });
const { reads, parameters } = mockDiscoveryClients(store);

type Scenario = { name: string; follows: number[]; global?: boolean };
const sessions: Scenario[] = [
  { name: "Spotlight", follows: broadcasters, global: true },
  { name: "12 prolific", follows: broadcasters.slice(0, 12) },
  { name: "96 prolific", follows: broadcasters },
  { name: "Mixed", follows: [...range(0, 12), ...broadcasters.slice(1, 85)] },
  { name: "96 occasional", follows: range(1, 96) },
  { name: "12 legacy first", follows: range(201, 96) }
];

// Ground truth comes from the publication log, never from the mock indexes
// or the handler's grouping algorithm. Locked cards count as published.
function published(session: Scenario, count = target) {
  const eligible = new Set(session.follows);
  const ranks: number[] = [];
  for (let rank = 0; rank < authors.length && ranks.length < count; rank++) {
    const author = authors[rank];
    if ((session.global || eligible.has(author)) && !legacy.has(author)) ranks.push(rank);
  }
  return ranks;
}

async function request(session: Scenario, limit: number, cursor?: string) {
  const user = { firebaseUid: "local", userId: "viewer", profileId: "viewer" };
  const event = {
    routeKey: "GET /feed",
    queryStringParameters: { following: String(!session.global), limit: String(limit), cursor },
    requestContext: { authorizer: { lambda: user } }
  } as unknown as APIGatewayProxyEventV2;
  store.follow(session.follows);
  const prior = { ...store.counts };
  const result = await handler(event);
  reads.mock.resetCalls();
  assert.equal(result.statusCode, 200);
  assert.equal(result.headers?.["cache-control"], "private, no-store");
  assert.doesNotMatch(result.body!, /private-original/);
  const { queries, indexRows, batches, keys } = store.counts;
  assert.ok(queries - prior.queries <= (session.global ? 4 : 13));
  assert.ok(indexRows - prior.indexRows <= (session.global ? 4 : 12) * (limit + 1));
  assert.ok(batches - prior.batches <= 3 && keys - prior.keys <= 6 * limit);

  const { posts, nextCursor, followingPage } = JSON.parse(result.body!);
  for (const value of [nextCursor, followingPage?.nextGroup, followingPage?.moreHere]) {
    if (value !== undefined) assert.match(value, /^[A-Za-z0-9_-]{1,512}$/);
  }
  assert.equal(Boolean(followingPage), !session.global);
  assert.ok(posts.length <= limit);
  const ranks: number[] = [];
  for (const post of posts) {
    const rank = idNumber(post.postId);
    const author = authors[rank];
    const follows = session.follows.includes(author);
    assert.ok(!legacy.has(author) && (session.global || follows));
    assert.equal(post.postId, postId(rank));
    assert.equal(post.profile.profileId, profileId(author));
    const allowed = visibility(rank) === "PUBLIC" ||
      (follows && (visibility(rank) === "FOLLOWERS" || author % 8 === 6));
    assert.equal(post.locked, !allowed);
    assert.equal(post.caption, allowed ? "Synthetic caption " + rank : "");
    if (!allowed) assert.deepEqual(post.media, []);
    ranks.push(rank);
  }
  return { ranks, nextCursor, followingPage };
}

async function read(first: Scenario, limit: number, rotate: boolean, count: number, later = first) {
  const delivered: number[] = [];
  const cursors: string[] = [];
  const pages: FeedPosition[] = [];
  let cursor: string | undefined;
  let empty = 0;
  store.resetCounts();
  do {
    assert.ok(pages.length < 32, "Session exceeded its local request budget");
    const page = await request(pages.length ? later : first, limit, cursor);
    if (!page.ranks.length) empty++;
    delivered.push(...page.ranks);
    cursors.push(cursor ?? "");
    pages.push(page);
    cursor = rotate ? nextFeedCursor(page, pages, cursors) : page.nextCursor;
    if (cursor) assert.ok(!cursors.includes(cursor), "Cursor repeated");
  } while (cursor && delivered.length < count);
  return { delivered, empty, pages: pages.length };
}

async function measure(session: Scenario, limit: number, rotate = false) {
  const recent = published(session);
  const { delivered, empty, pages } = await read(session, limit, rotate, target);
  assert.ok(delivered.length >= target);
  assert.equal(new Set(delivered).size, delivered.length, "Duplicate in a stable session");
  const seen = delivered.slice(0, target);
  if (session.global || session.follows.length <= 12) assert.deepEqual(seen, recent);
  const perAuthor = new Map<number, number>();
  const lastRank = new Map<number, number>();
  for (const rank of seen) {
    const author = authors[rank];
    assert.ok(rank > (lastRank.get(author) ?? -1), "Older posts must follow newer ones per creator");
    lastRank.set(author, rank);
    perAuthor.set(author, (perAuthor.get(author) ?? 0) + 1);
  }
  if (rotate && limit === 8 && !session.global && session.follows.length === 96) {
    assert.ok(perAuthor.size >= 40, "An active follow group dominated the first six turns");
    assert.ok(empty <= 1, "Legacy-only groups should get one turn per round");
  }
  const { queries, indexRows, batches, keys } = store.counts;
  return {
    session: session.name, order: session.global ? "global" : rotate ? "rotate" : "serial",
    limit, pages, empty, queries, indexRows, batches, keys,
    authors: perAuthor.size, topAuthorPosts: Math.max(...perAuthor.values()),
    newest48: recent.filter(rank => seen.includes(rank)).length
  };
}

// A change from a second device can shift the 12th creator across a group
// boundary. These particular edits happen before the affected posts are due.
async function changeFollows(before: number[], after: number[], rotate: boolean) {
  const updated = { name: "after", follows: after };
  const eligible = published(updated, Infinity);
  const { delivered } = await read({ name: "before", follows: before }, 8, rotate, Infinity, updated);
  if (rotate) assert.deepEqual(delivered.toSorted((a, b) => a - b), eligible);
  return {
    change: before.length + " → " + after.length, rotate,
    eligible: eligible.length, skipped: eligible.filter(rank => !delivered.includes(rank)).length,
    repeats: delivered.length - new Set(delivered).size
  };
}

try {
  console.log("Local authenticated sessions, 120,000 profiles, " + authors.length + " posts.");
  const results = [];
  for (const session of sessions) {
    if (!session.global) results.push(await measure(session, 8));
    for (const limit of [8, 12]) results.push(await measure(session, limit, true));
  }
  console.table(results);
  const changes = [];
  for (const rotate of [false, true]) {
    changes.push(await changeFollows(range(1, 13), range(2, 12), rotate));
    changes.push(await changeFollows(range(2, 12), range(1, 13), rotate));
  }
  console.table(changes);
  // Read to exhaustion across three turns with legacy-only, full and short groups.
  const complete = { name: "81 occasional", follows: range(201, 81) };
  const { delivered } = await read(complete, 8, true, Infinity);
  assert.deepEqual(delivered.toSorted((a, b) => a - b), published(complete, Infinity));
  console.log("Complete rotation verified for all " + delivered.length + " eligible posts.");
  assert.equal(parameters.mock.callCount(), 1);
  console.log("Logical reads only. No AWS calls, simulated traffic rates or billing estimates.");
} finally {
  mock.restoreAll();
}
