import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import test, { type TestContext } from "node:test";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { BatchGetCommand, GetCommand, QueryCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "../lib/dynamodb.js";
import { conflictMarker } from "../lib/moderation-queue.js";
import { reportKey } from "../lib/reports.js";
import { handler } from "./moderation.js";

Object.assign(process.env, {
  PROFILES_TABLE_NAME: "profiles", USERS_TABLE_NAME: "users", POSTS_TABLE_NAME: "posts",
  MEDIA_BASE_URL: "https://dtest.cloudfront.net", MEDIA_SIGNING_KEY_PAIR_ID: "TEST"
});

const account = { userId: "reviewer", profileId: "team", firebaseUid: "test", emailVerified: true };
const getReports = "GET /moderation/reports";
const getDecisions = "GET /moderation/decisions";
const review = "POST /moderation/review";
const decide = "POST /moderation/decisions";
type Row = Record<string, unknown>;
const createdAt = "2026-01-01T00:00:00.000Z";

async function call(routeKey: string, status: number, body?: Row, params?: Row, user: Row = account) {
  const response = await handler({
    routeKey, requestContext: { authorizer: { lambda: user } },
    queryStringParameters: params,
    body: body && JSON.stringify(body)
  } as unknown as APIGatewayProxyEventV2);
  assert.equal(response.statusCode, status);
  assert.equal(response.headers?.["cache-control"], "private, no-store");
  assert.doesNotMatch(response.body!, /moderatorKey|reporterId|secret-actor|internal detail|reviewerId|reportConflict|FIREBASE_UID#/);
  return JSON.parse(response.body!);
}

function services(t: TestContext, signingParameter = "/test/moderation") {
  // Give independent signing tests distinct entries in the warm key cache.
  process.env.MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME = signingParameter;
  const report = {
    ...reportKey("one", "secret-actor"), postId: "one", reporterId: "secret-actor",
    createdAt, reason: "unsafe", profileId: "owner", target: "post"
  };
  const photo = "posts/processed/images-v2/owner/one/publish/0.jpg";
  const state = {
    grant: randomBytes(32).toString("hex") as string | undefined,
    target: {
      status: "READY", postId: "one", profileId: "owner", version: 3, createdAt,
      caption: "Private text", publicPreview: "Public text", visibility: "MEMBERS",
      media: [{ mediaId: "photo", type: "IMAGE", position: 0, processedKey: photo }] as Row[]
    },
    report,
    writes: [] as TransactWriteCommand[],
    archive: [] as Row[],
    pages: [] as QueryCommand[],
    fail: undefined as Error | undefined,
    sign: 0
  };
  t.mock.method(documentClient, "send", async (cmd: BatchGetCommand | GetCommand | QueryCommand | TransactWriteCommand) => {
    if (cmd instanceof TransactWriteCommand) {
      state.writes.push(cmd);
      if (state.fail) throw state.fail;
      const items = cmd.input.TransactItems!;
      assert.equal(items[0].ConditionCheck?.TableName, "users");
      assert.equal(items[1].ConditionCheck?.Key?.PK, "PROFILE#team");
      state.archive.push(items.find(item => item.Put)?.Put?.Item as Row);
      return {};
    }
    if (cmd instanceof BatchGetCommand) {
      assert.deepEqual(cmd.input.RequestItems!.posts.Keys, [{ PK: "POST#one", SK: "METADATA" }]);
      return { Responses: { posts: [{ PK: "POST#one", SK: "METADATA", ...state.target }] } };
    }
    assert.equal(cmd.input.ConsistentRead, true);
    if (cmd instanceof QueryCommand) {
      state.pages.push(cmd);
      if (!cmd.input.ExpressionAttributeValues?.[":open"]) return { Items: state.archive };
      return { Items: [report], LastEvaluatedKey: { PK: report.PK, SK: report.SK } };
    }
    switch (cmd.input.Key?.PK) {
      case "FIREBASE_UID#test": return { Item: { ...account, moderatorKey: state.grant } };
      case "PROFILE#team": return { Item: account };
      case "PROFILE#owner": return { Item: { profileId: "owner", username: "river" } };
      case "MODERATION#OPEN": return { Item: state.report };
      case "MODERATION#CLOSED": return { Item: state.archive.find(item => item.SK === cmd.input.Key?.SK) };
      case "POST#one": return { Item: state.target };
      default: throw new Error("unexpected key");
    }
  });
  t.mock.method(SSMClient.prototype, "send", async (command: GetParameterCommand) => {
    state.sign++;
    assert.deepEqual(command.input, { Name: signingParameter, WithDecryption: true });
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    return { Parameter: { Value: privateKey.export({ type: "pkcs8", format: "pem" }) } };
  });
  return state;
}

async function selectReport() {
  const page = await call(getReports, 200);
  return { reportToken: page.reports[0].reportToken };
}

const hide = (reviewToken: string) => ({ reviewToken, action: "hide-post", rationale: "unsafe", confirm: true });

test("every route checks a live grant and verified account even with a cached menu hint", async t => {
  const state = services(t);
  state.grant = undefined;
  for (const route of [getReports, getDecisions, review, decide]) {
    await call(route, 401, {}, {}, {});
    await call(route, 403, {}, {}, { ...account, emailVerified: false });
    await call(route, 403, {}, {}, { ...account, canModerate: true });
  }
  assert.equal(state.pages.length, 0);
  assert.equal(state.writes.length, 0);
});

test("filtered empty pages continue without revealing a report key or accepting a cross-filter cursor", async t => {
  const state = services(t);
  const empty = await call(getReports, 200, undefined, { reason: "spam" });
  assert.deepEqual(empty.reports, []);
  assert.ok(empty.nextCursor);
  const cursor = empty.nextCursor;
  await call(getReports, 409, undefined, { cursor, reason: "unsafe" });
  await call(getDecisions, 409, undefined, { cursor });
  await call(getReports, 200, undefined, { cursor, reason: "spam" });
  assert.equal(state.pages.length, 2);
  assert.deepEqual(state.pages[1].input.ExclusiveStartKey, reportKey("one", "secret-actor"));
  assert.equal(state.pages[1].input.Limit, 20);
});

test("strict inputs reject direct post lookup, invalid reasons and unconfirmed writes", async t => {
  const state = services(t);
  await call(getReports, 400, undefined, { limit: "999" });
  await call(review, 400, { postId: "one", includeMedia: true });
  const source = await selectReport();
  await call(review, 400, { ...source, profileId: "owner" });
  await call(review, 400, source, { target: "post" });
  await call(decide, 409, hide(source.reportToken));
  const { reviewToken } = await call(review, 200, source);
  for (const changes of [{ confirm: false }, { confirm: 1 }, { rationale: "appeal" }, { reviewerId: "another" }]) {
    await call(decide, 400, { ...hide(reviewToken), ...changes });
  }
  await call(decide, 409, { ...hide(reviewToken), action: "remove-comment" });
  assert.equal(state.writes.length, 0);
  assert.equal(state.sign, 0);
});

test("only an explicit post review can sign exact legacy photo paths belonging to its album", async t => {
  const state = services(t, "/test/moderation-legacy");
  const first = { type: "IMAGE", mediaId: "m_photo", position: 0, processedKey: "posts/processed/owner/one/0-m_photo.jpg" };
  const second = { type: "IMAGE", mediaId: "m_other", position: 1, processedKey: "posts/processed/owner/one/1-m_other.jpg" };
  state.target.media = [first, second];
  for (const target of ["preview", undefined]) {
    Object.assign(state.report, { target });
    const source = await selectReport();
    const text = await call(review, 200, source);
    assert.equal(text.canShowMedia, false);
    assert.equal(text.caption, undefined);
    await call(review, 409, { ...source, includeMedia: true });
  }
  state.report.target = "post";
  const source = await selectReport();
  const media = () => call(review, 200, { ...source, includeMedia: true });
  for (const processedKey of [
    "posts/processed/another/one/1-m_other.jpg", "posts/processed/owner/two/1-m_other.jpg",
    "posts/processed/owner/one/1-m_photo.jpg", "posts/processed/owner/one/0-m_other.jpg",
    "posts/processed/owner/one/1-m_other-preview.webp", "posts/processed/owner/one/1-m_other.jpg/extra",
    "posts/original/owner/one/1-m_other.jpg"
  ]) {
    state.target.media = [first, { ...second, processedKey }];
    assert.deepEqual((await media()).media, []);
  }
  assert.equal(state.sign, 0);
  state.target.media = [first, second];
  const result = await media();
  assert.equal(state.sign, 1);
  assert.deepEqual(result.media.map(({ url }: { url: string }) => new URL(url).pathname),
    ["/" + first.processedKey, "/" + second.processedKey]);
  // A stale inspection of the old output cannot authorize a replacement.
  state.target.media = [first];
  await call(decide, 409, hide(result.reviewToken));
  assert.equal(state.writes.length, 0);
});

test("media signing only covers the reported output and expires within five minutes", async t => {
  const state = services(t);
  const source = await selectReport();
  const text = await call(review, 200, source);
  assert.equal(text.caption, "Private text");
  assert.ok(!text.media);
  assert.equal(state.sign, 0);
  const media = () => call(review, 200, { ...source, includeMedia: true });
  const image = state.target.media[0];
  for (const processedKey of [
    "posts/original/owner/one/photo.jpg", "posts/processed/images-v2/owner/two/publish/0.jpg",
    "posts/processed/images-v2/owner/one/../0.jpg"
  ]) {
    state.target.media = [{ ...image, processedKey }];
    assert.deepEqual((await media()).media, []);
  }
  assert.equal(state.sign, 0);
  state.target.media = [image];
  const signed = new URL((await media()).media[0].url);
  assert.equal(signed.pathname, "/" + image.processedKey);
  assert.equal(signed.searchParams.get("Key-Pair-Id"), "TEST");
  // CloudFront's canned-policy signer rounds the expiry to the nearest second.
  const ttl = Number(signed.searchParams.get("Expires")) - Math.round(Date.now() / 1000);
  assert.ok(ttl > 290 && ttl <= 300);
  const hlsPrefix = "posts/processed/owner/one/0-clip/hls";
  state.target.media = [{ type: "VIDEO", position: 0, mediaId: "clip", hlsPrefix,
    playlistKey: hlsPrefix + "/master.m3u8" }];
  const playlist = new URL((await media()).media[0].hlsUrl);
  assert.equal(playlist.pathname, "/" + hlsPrefix + "/master.m3u8");
  assert.ok(playlist.searchParams.has("Hls-Signature"));
  assert.equal(state.sign, 1);
});

test("stale content, reports or replaced grants invalidate previously confirmed data", async t => {
  const state = services(t);
  const source = await selectReport();
  const first = await call(review, 200, source);
  state.target.caption = "Changed";
  await call(decide, 409, hide(first.reviewToken));
  const latest = await call(review, 200, source);
  state.grant = randomBytes(32).toString("hex");
  await call(decide, 409, hide(latest.reviewToken));
  await call(review, 409, source);
  const fresh = await selectReport();
  state.report.reason = "spam";
  await call(review, 409, fresh);
  assert.equal(state.writes.length, 0);
});

test("transaction denials, conflicts and unknown failures produce distinct safe responses", async t => {
  const state = services(t);
  const item = await call(review, 200, await selectReport());
  const cancel = (index: number) => new TransactionCanceledException({
    $metadata: {}, message: "internal detail",
    CancellationReasons: Array.from({ length: 4 }, (_, i) => ({ Code: index === i ? "ConditionalCheckFailed" : "None" }))
  });
  state.fail = cancel(1);
  await call(decide, 403, hide(item.reviewToken));
  state.fail = cancel(3);
  await call(decide, 409, hide(item.reviewToken));
  state.fail = new Error("internal detail");
  await call(decide, 503, hide(item.reviewToken));
  assert.equal(state.archive.length, 0);
  assert.equal(state.writes.length, 3);
});

test("web decisions log the actor internally but never return identity or copy content to the audit row", async t => {
  const state = services(t);
  const { reviewToken } = await call(review, 200, await selectReport());
  const { decision } = await call(decide, 200, hide(reviewToken));
  assert.equal(state.archive[0].reviewerId, account.userId);
  assert.doesNotMatch(JSON.stringify(state.archive), /secret-actor|Private text|Public text|processedKey|reviewToken/);
  state.target.status = "HIDDEN";
  state.target.version++;
  assert.deepEqual((await call(getDecisions, 200)).decisions, [decision]);
  state.target.status = "DELETED";
  assert.deepEqual((await call(getDecisions, 200)).decisions, [{ ...decision, unavailable: true }]);
});

test("case lookup is metadata only and returns the same empty response for missing and ineligible cases", async t => {
  const state = services(t);
  const { reviewToken } = await call(review, 200, await selectReport());
  const { decision } = await call(decide, 200, hide(reviewToken));
  state.target.status = "HIDDEN";
  state.target.version++;
  const lookupCaseId = decision.caseId;
  await call(review, 400, { lookupCaseId, includeMedia: true });
  await call(review, 400, { lookupCaseId: "one" });
  assert.deepEqual(await call(review, 200, { lookupCaseId }), { decisions: [decision] });
  state.archive[0].reportConflict = conflictMarker(lookupCaseId, account.userId);
  assert.deepEqual(await call(review, 200, { lookupCaseId }), { decisions: [] });
  state.archive.length = 0;
  assert.deepEqual(await call(review, 200, { lookupCaseId }), { decisions: [] });
  assert.equal(state.sign, 0);
});

test("a withdrawn preview allows dismissal without exposing the remaining post or its author", async t => {
  const state = services(t);
  state.report.target = "preview";
  state.target.publicPreview = "";
  const result = await call(review, 200, await selectReport());
  assert.equal(result.status, "MISSING");
  assert.deepEqual(result.actions, ["resolve"]);
  assert.doesNotMatch(JSON.stringify(result), /caption|publicPreview|author|visibility/);
  await call(decide, 409, { ...hide(result.reviewToken), action: "clear-preview" });
  assert.equal(state.writes.length, 0);
});
