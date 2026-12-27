import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mock } from "node:test";
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { handler } from "../src/handlers/get-feed.js";
import { documentClient } from "../src/lib/dynamodb.js";
import {
  SyntheticStore, followCount, postId, postsPerProfile, profileCount, profileId, visibility
} from "./discovery-fixture.js";

const pageSize = 8;
const creatorsPerGroup = 12;
const warmups = 8;
const samples = Number(process.argv[2] ?? 72);
assert.ok(Number.isSafeInteger(samples) && samples >= 20 && samples <= 1000,
  "Supply a sample count between 20 and 1000.");

type Mode = "discover" | "feed" | "following";
const modes: Mode[] = ["discover", "feed", "following"];

function event(mode: Mode, cursor?: string) {
  const viewer = { firebaseUid: "local", userId: "viewer", profileId: "viewer" };
  return {
    routeKey: mode === "discover" ? "GET /discover" : "GET /feed",
    queryStringParameters: { cursor, following: String(mode === "following") },
    requestContext: mode === "discover" ? {} : { authorizer: { lambda: viewer } }
  } as unknown as APIGatewayProxyEventV2;
}

// Independent of index lookup code. Every creator publishes once per round,
// with the first 48 creators forming four consecutive groups of follows.
function expectedRank(mode: Mode, offset: number) {
  if (mode !== "following") return offset;
  const groupSize = creatorsPerGroup * postsPerProfile;
  const groupStart = Math.floor(offset / groupSize) * creatorsPerGroup;
  const round = Math.floor((offset % groupSize) / creatorsPerGroup);
  return round * profileCount + groupStart + offset % creatorsPerGroup;
}

function checkPage(mode: Mode, offset: number, body: string) {
  const { posts, nextCursor } = JSON.parse(body);
  assert.doesNotMatch(body, /private-original/);
  assert.equal(posts.length, pageSize);
  const end = mode === "following" ? followCount * postsPerProfile : profileCount * postsPerProfile;
  assert.equal(Boolean(nextCursor), offset + pageSize < end);
  let signatures = 0;
  function signed(url: string) {
    const parsed = new URL(url);
    assert.equal(parsed.origin, "https://cdn.invalid");
    assert.ok(parsed.searchParams.get("Signature"));
    signatures++;
  }
  for (const [index, post] of posts.entries()) {
    const rank = expectedRank(mode, offset + index);
    const creator = rank % profileCount;
    const viewer = mode !== "discover";
    const follows = viewer && creator < followCount;
    const allowed = visibility(rank) === "PUBLIC" ||
      (follows && (visibility(rank) === "FOLLOWERS" || creator % 8 === 6));
    assert.equal(post.postId, postId(rank));
    assert.equal(post.profile.profileId, profileId(creator));
    assert.equal(post.visibility, visibility(rank));
    assert.equal(post.locked, !allowed);
    assert.equal(post.caption, allowed ? "Synthetic caption " + rank : "");
    assert.equal(post.liked, viewer && allowed && rank % 3 === 0);
    assert.equal(post.saved, viewer && allowed && rank % 5 === 0);
    assert.equal(post.media.length, allowed ? (rank % 4 === 1 ? 3 : 1) : 0);
    signed(post.profile.image.url);
    for (const media of post.media) {
      signed(media.url);
      if (rank % 4 === 2) signed(media.sources.hls.url);
    }
  }
  return { nextCursor: nextCursor as string | undefined, signatures };
}

const store = new SyntheticStore();
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ format: "pem", type: "pkcs8" });
Object.assign(process.env, {
  POSTS_TABLE_NAME: "posts", PROFILES_TABLE_NAME: "profiles",
  SUBSCRIPTIONS_TABLE_NAME: "subscriptions", STRIPE_MODE: "test",
  MEDIA_BASE_URL: "https://cdn.invalid", MEDIA_SIGNING_KEY_PAIR_ID: "fixture",
  MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME: "synthetic"
});
// Intercept before either SDK can send a request or resolve credentials.
const reads = mock.method(documentClient, "send", async (command: unknown) => store.send(command));
const parameters = mock.method(SSMClient.prototype, "send", async (command: unknown) => {
  assert.ok(command instanceof GetParameterCommand && command.input.Name === "synthetic");
  return { Parameter: { Value: pem } };
});

async function measure(mode: Mode, count: number) {
  const timings: number[] = [];
  let signatures = 0;
  let offset = 0;
  let cursor: string | undefined;
  store.counts = { queries: 0, rows: 0, batches: 0, keys: 0 };
  for (let page = 0; page < count; page++) {
    const request = event(mode, cursor);
    const prior = { ...store.counts };
    const start = performance.now();
    const response = await handler(request);
    timings.push(performance.now() - start);
    reads.mock.resetCalls();
    assert.equal(response.statusCode, 200);
    // Guard each page independently so one unexpectedly expensive page
    // cannot hide in the mean. All expected reads are served on first try.
    const { queries, rows, batches, keys } = store.counts;
    assert.equal(queries - prior.queries, mode === "following" ? 13 : 4);
    assert.ok(rows - prior.rows <= (mode === "following" ? 121 : 36));
    assert.ok(batches - prior.batches <= (mode === "discover" ? 2 : 3));
    assert.ok(keys - prior.keys <= (mode === "discover" ? 16 : 44));
    const checked = checkPage(mode, offset, response.body!);
    signatures += checked.signatures;
    cursor = checked.nextCursor;
    offset = cursor ? offset + pageSize : 0;
  }
  const { queries, rows, batches, keys } = store.counts;
  timings.sort((a, b) => a - b);
  const percentile = (fraction: number) => timings[Math.ceil(count * fraction) - 1].toFixed(2);
  const perPage = (total: number) => Number((total / count).toFixed(2));
  return {
    mode,
    pagesPerSecond: (1000 * count / timings.reduce((sum, ms) => sum + ms, 0)).toFixed(1),
    p50ms: percentile(0.5), p95ms: percentile(0.95),
    queries: perPage(queries), queryRows: perPage(rows), batches: perPage(batches),
    batchKeys: perPage(keys), signedUrls: perPage(signatures)
  };
}

try {
  console.log(`Local mock, ${process.version} ${process.platform}/${process.arch}. ` +
    `${profileCount} profiles × ${postsPerProfile} posts. ${samples} sequential pages per mode.`);
  for (const mode of modes) await measure(mode, warmups);
  const results = [];
  for (const mode of modes) results.push(await measure(mode, samples));
  assert.equal(parameters.mock.callCount(), 1, "The warm handler should reuse its signing key.");
  console.table(results);
  console.log("Counts are averages per page. No AWS, network, cold starts or concurrent users.");
} finally {
  mock.restoreAll();
}
