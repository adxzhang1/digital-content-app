/**
 * Opt-in integration test against DynamoDB Local. This runner never accepts a
 * deployment target, table name, credential or URL from the caller.
 */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { devNull } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import {
  CreateTableCommand, DeleteTableCommand, type TransactWriteItemsCommandInput
} from "@aws-sdk/client-dynamodb";
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { v7 as uuid } from "uuid";
import type {
  Action, Decision, Decisions, Reports, Review, ReviewSource, Target
} from "../../../apps/web/src/features/moderation/types.js";
import { mappingKey } from "../src/lib/account-mapping.js";
import { activityIdPattern, inboxKey } from "../src/lib/activity.js";
import { feedIndexKeys } from "../src/lib/feed-index.js";
import { reportKey } from "../src/lib/reports.js";

assert.equal(process.argv.length, 2, "Run without arguments against DynamoDB Local.");
const endpoint = "http://127.0.0.1:18128";
const prefix = "LocalModerator-" + randomUUID();
const posts = prefix + "-Posts";
const users = prefix + "-Users";
const profiles = prefix + "-Profiles";

// Set the SDK environment before loading the application's singleton client.
// Never fall back to EC2 metadata, SSO, profiles, container or shared credentials.
for (const name of Object.keys(process.env)) {
  if (name.startsWith("AWS_") || /^(https?|all)_proxy$/i.test(name)) delete process.env[name];
}
Object.assign(process.env, {
  AWS_ACCESS_KEY_ID: "LocalTestOnly", AWS_SECRET_ACCESS_KEY: "local-placeholder",
  AWS_REGION: "us-east-1", AWS_MAX_ATTEMPTS: "1", AWS_EC2_METADATA_DISABLED: "true",
  AWS_CONFIG_FILE: devNull, AWS_SHARED_CREDENTIALS_FILE: devNull,
  AWS_ENDPOINT_URL: endpoint, AWS_ENDPOINT_URL_DYNAMODB: endpoint,
  POSTS_TABLE_NAME: posts, PROFILES_TABLE_NAME: profiles, USERS_TABLE_NAME: users
});

const { documentClient: db } = await import("../src/lib/dynamodb.js");
type BeforeWrite = (request: TransactWriteItemsCommandInput) => Promise<void>;
let beforeWrite: BeforeWrite | undefined;
const databaseErrors: string[] = [];
// Check the actual, resolved wire target on *every* command. Also allow tests
// to change a real row between final application checks and transaction commit.
db.middlewareStack.add(next => async args => {
  const request = args.request as {
    protocol: string; hostname: string; port?: number; path: string;
    headers: Record<string, string>;
  };
  assert.equal(request.protocol, "http:");
  assert.equal(request.hostname, "127.0.0.1");
  assert.equal(request.port, 18128);
  assert.equal(request.path, "/");
  if (request.headers["x-amz-target"]?.endsWith(".TransactWriteItems")) {
    await beforeWrite?.(args.input as TransactWriteItemsCommandInput);
  }
  try {
    return await next(args);
  } catch (error) {
    if (error instanceof Error && error.name !== "TransactionCanceledException") {
      databaseErrors.push(error.name + " " + error.message);
    }
    throw error;
  }
}, { step: "finalizeRequest", name: "requireLocalModeratorDatabase" });
const { handler } = await import("../src/handlers/moderation.js");
const { handler: activityHandler } = await import("../src/handlers/activity.js");

const created: string[] = [];
async function createTable(TableName: string) {
  const keySchema = (index: string) => [
    { AttributeName: index + "PK", KeyType: "HASH" as const },
    { AttributeName: index + "SK", KeyType: "RANGE" as const }
  ];
  const indexes = TableName === posts ? ["GSI1", "GSI2"] : [];
  await db.send(new CreateTableCommand({
    TableName, BillingMode: "PAY_PER_REQUEST",
    AttributeDefinitions: ["", ...indexes].flatMap(keySchema).map(({ AttributeName }) => ({
      AttributeName, AttributeType: "S"
    })),
    KeySchema: keySchema(""),
    GlobalSecondaryIndexes: indexes.length ? indexes.map(IndexName => ({
      IndexName, KeySchema: keySchema(IndexName),
      Projection: { ProjectionType: IndexName === "GSI1" ? "ALL" : "KEYS_ONLY" }
    })) : undefined
  }));
  // Never delete a table unless creation succeeded in this exact run.
  created.push(TableName);
}

type Key = { PK: string; SK: string };

async function put(TableName: string, Item: Record<string, unknown>) {
  await db.send(new PutCommand({ TableName, Item }));
}

async function read({ PK, SK }: Key) {
  return (await db.send(new GetCommand({
    TableName: posts, Key: { PK, SK }, ConsistentRead: true
  }))).Item;
}

async function remove({ PK, SK }: Key) {
  await db.send(new DeleteCommand({ TableName: posts, Key: { PK, SK } }));
}

function actor(username: string) {
  const user = {
    userId: "u_" + uuid(), profileId: "p_" + uuid(), firebaseUid: "local-" + uuid(),
    emailVerified: true
  };
  const metadata = {
    PK: "PROFILE#" + user.profileId, SK: "METADATA", status: "ACTIVE",
    userId: user.userId, profileId: user.profileId, username, displayName: username
  };
  const grant = {
    ...mappingKey(user.firebaseUid), userId: user.userId, profileId: user.profileId,
    moderatorKey: randomBytes(32).toString("hex")
  };
  return { user, metadata, grant };
}

const primary = actor("reviewer");
const peer = actor("otherreviewer");
const creator = actor("creator");
const commenter = actor("commenter");
const reporter = actor("reporter");
const actors = [primary, peer, creator, commenter, reporter];

async function seedActors() {
  for (const person of actors) await put(profiles, person.metadata);
  for (const mod of [primary, peer]) await put(users, mod.grant);
}

async function seedReport(target: Target, replyAuthor = commenter) {
  const postId = "post_" + uuid();
  const commentId = uuid();
  const createdAt = new Date().toISOString();
  const profileId = creator.user.profileId;
  const reporterId = reporter.user.userId;
  const visibility = target === "preview" ? "MEMBERS" : "PUBLIC";
  const feed = feedIndexKeys({ visibility, postId, createdAt })!;
  const post = {
    PK: "POST#" + postId, SK: "METADATA", postId, profileId, createdAt, visibility,
    status: "READY", version: 1, commentCount: target === "comment" ? 1 : 0,
    caption: "Synthetic post caption", ...(target === "preview" && { publicPreview: "Public preview" }),
    media: [{
      type: "IMAGE", position: 0, mediaId: "local",
      processedKey: `posts/processed/images-v2/${profileId}/${postId}/local/0.jpg`
    }],
    GSI1PK: "PROFILE#" + profileId, GSI1SK: "POST#" + createdAt + "#" + postId, ...feed
  };
  const report = {
    ...reportKey(postId, reporterId, target === "comment" ? commentId : undefined),
    postId, profileId, createdAt, target, reporterId, reason: "spam",
    ...(target === "comment" && { commentId })
  };
  const comment = {
    PK: post.PK, SK: "COMMENT#" + commentId, commentId, createdAt,
    profileId: replyAuthor.user.profileId, body: "Synthetic reply"
  };
  const activity = {
    ...inboxKey(profileId, commentId), id: commentId, postId, kind: "COMMENT", createdAt,
    actorProfileId: replyAuthor.user.profileId, actorUserId: replyAuthor.user.userId,
    expiresAt: Math.floor(Date.now() / 1000) + 3600
  };
  await put(posts, post);
  if (target === "comment") {
    await put(posts, comment);
    if (replyAuthor !== creator) await put(posts, activity);
  }
  await put(posts, report);
  return { post, report, comment, activity };
}
type Fixture = Awaited<ReturnType<typeof seedReport>>;

async function assertIndexes({ post }: Fixture, visible: boolean, discoverable = visible) {
  const metadata = await read(post);
  assert.ok(metadata);
  for (const index of ["GSI1", "GSI2"] as const) {
    const present = index === "GSI1" ? visible : discoverable;
    const pk = `${index}PK` as const;
    const sk = `${index}SK` as const;
    assert.equal(metadata[pk], present ? post[pk] : undefined);
    assert.equal(metadata[sk], present ? post[sk] : undefined);
    for (let attempt = 0; ; attempt++) {
      const { Items } = await db.send(new QueryCommand({
        TableName: posts, IndexName: index,
        KeyConditionExpression: pk + " = :pk AND " + sk + " = :sk",
        ExpressionAttributeValues: { ":pk": post[pk], ":sk": post[sk] }
      }));
      if (Items?.length === Number(present)) {
        if (present) assert.equal(Items[0].PK, post.PK);
        break;
      }
      assert.ok(attempt < 40, index + " did not converge");
      await delay(25);
    }
  }
}

type Moderator = typeof primary;
type Route =
  | "GET /moderation/reports" | "GET /moderation/decisions"
  | "POST /moderation/review" | "POST /moderation/decisions";

async function invoke(routeKey: Route, input: object, mod: Moderator) {
  const event = {
    routeKey,
    requestContext: { authorizer: { lambda: mod.user } },
    ...(routeKey.startsWith("GET") ? { queryStringParameters: input } : { body: JSON.stringify(input) })
  } as unknown as APIGatewayProxyEventV2;
  const result = await handler(event);
  assert.deepEqual(databaseErrors, [], "Unexpected DynamoDB errors: " + databaseErrors.join(", "));
  assert.equal(result.headers?.["cache-control"], "private, no-store");
  assert.doesNotMatch(result.body!, /reporterId|reviewerId|moderatorKey|processedKey/);
  assert.ok(!result.body!.includes(reporter.user.userId));
  assert.ok(!result.body!.includes(mod.grant.moderatorKey));
  return result;
}

async function api<T>(route: Route, input: object = {}, mod = primary): Promise<T> {
  const result = await invoke(route, input, mod);
  assert.equal(result.statusCode, 200, route + " failed with " + result.statusCode);
  return JSON.parse(result.body!);
}

const inspect = (source: ReviewSource, mod = primary) =>
  api<Review>("POST /moderation/review", source, mod);
const history = async (mod = primary) => (await api<Decisions>("GET /moderation/decisions", {}, mod)).decisions;

async function review({ report }: Fixture, mod = primary) {
  const { reports } = await api<Reports>("GET /moderation/reports", {
    target: report.target, reason: report.reason
  }, mod);
  const selected = reports.find(row => row.postId === report.postId);
  assert.ok(selected);
  const result = await inspect({ reportToken: selected.reportToken }, mod);
  assert.equal(result.postId, report.postId);
  assert.equal(result.target, report.target);
  assert.equal(result.media, undefined);
  return result;
}

function decision(reviewed: Review, action: Action, mod = primary) {
  assert.ok(reviewed.actions.includes(action));
  return invoke("POST /moderation/decisions", {
    reviewToken: reviewed.reviewToken, action, confirm: true,
    rationale: action === "resolve" ? "no-violation" : action === "restore-post" ? "mistake" : "spam"
  }, mod);
}

const expectedNotices = new Map<string, { saved: Decision; recipient: typeof creator }>();

// This tiny table belongs exclusively to this invocation. Inspect every
// notice, including any incorrectly delivered outside the known recipients.
async function noticeRows() {
  const result = await db.send(new ScanCommand({
    TableName: posts, ConsistentRead: true,
    FilterExpression: "#kind = :notice",
    ExpressionAttributeNames: { "#kind": "kind" },
    ExpressionAttributeValues: { ":notice": "MODERATION" }
  }));
  assert.equal(result.LastEvaluatedKey, undefined, "The local fixture exceeded one scan page");
  return (result.Items ?? []).sort((a, b) => a.id.localeCompare(b.id));
}

async function commit(reviewed: Review, action: Action, recipient = creator, mod = primary) {
  const result = await decision(reviewed, action, mod);
  assert.equal(result.statusCode, 200, action + " failed with " + result.statusCode);
  const { decision: saved } = JSON.parse(result.body!) as { decision: Decision };
  assert.equal(saved.action, action);
  assert.equal(saved.postId, reviewed.postId);
  const archive = await read({ PK: "MODERATION#CLOSED", SK: "REVIEW#" + saved.caseId });
  assert.equal(archive?.reviewerId, mod.user.userId);
  assert.doesNotMatch(JSON.stringify(archive), /reporterId|moderatorKey|Synthetic post caption|Synthetic reply/);
  assert.deepEqual((await history(mod)).find(row => row.caseId === saved.caseId), saved);
  if (action !== "resolve") expectedNotices.set(saved.caseId, { saved, recipient });
  return saved;
}

// Change database state after the handler's last authorization and content
// reads, before DynamoDB evaluates the transaction. No SDK calls are mocked.
async function conflict(
  reviewed: Review, action: Action, expected: 403 | 409, change: BeforeWrite
) {
  const prior = await history(peer);
  const notices = await noticeRows();
  let changed = false;
  beforeWrite = async request => {
    assert.equal(changed, false);
    await change(request);
    changed = true;
  };
  try {
    const result = await decision(reviewed, action);
    assert.ok(changed, "Expected a real TransactWriteItems request");
    assert.equal(result.statusCode, expected);
  } finally {
    beforeWrite = undefined;
  }
  assert.deepEqual(await history(peer), prior, "A rejected decision changed the audit trail");
  assert.deepEqual(await noticeRows(), notices, "A rejected decision changed a private notice");
}

async function checkAccessAndResolve() {
  const fixture = await seedReport("post");
  const { post, report } = fixture;
  assert.equal((await invoke("GET /moderation/reports", {}, reporter)).statusCode, 403);
  const ready = await review(fixture);
  assert.equal((await decision(ready, "resolve", peer)).statusCode, 409);
  const rotated = { ...primary.grant, moderatorKey: randomBytes(32).toString("hex") };
  await conflict(ready, "resolve", 403, () => put(users, rotated));
  assert.equal((await decision(ready, "resolve")).statusCode, 409);
  primary.grant = rotated;
  const fresh = await review(fixture);
  await conflict(fresh, "resolve", 403, () =>
    put(profiles, { ...primary.metadata, status: "SUSPENDED" }));
  assert.equal((await invoke("GET /moderation/reports", {}, primary)).statusCode, 403);
  await put(profiles, primary.metadata);
  assert.deepEqual(await read(report), report);
  await commit(await review(fixture), "resolve");
  assert.equal(await read(report), undefined);
  assert.deepEqual(await read(post), post);
  assert.equal((await decision(fresh, "resolve")).statusCode, 409);
  console.log("Passed grant rotation, suspension, isolated review tokens and resolve.");
}

async function checkComment() {
  const fixture = await seedReport("comment");
  const { post, comment, activity, report } = fixture;
  const ready = await review(fixture);
  assert.equal(ready.comment, comment.body);
  assert.equal(ready.caption, undefined);
  for (const { metadata } of [commenter, creator]) {
    await conflict(ready, "remove-comment", 409, () =>
      put(profiles, { ...metadata, status: "SUSPENDED" }));
    await put(profiles, metadata);
    assert.deepEqual(await read(comment), comment);
    assert.deepEqual(await read(activity), activity);
  }

  // A replaced inbox row must prevent *all* writes, including the decrement.
  const replacement = { ...activity, kind: "LIKE" };
  await conflict(ready, "remove-comment", 409, () => put(posts, replacement));
  assert.deepEqual(await read(activity), replacement);
  assert.deepEqual(await read(comment), comment);
  assert.deepEqual(await read(report), report);
  assert.deepEqual(await read(post), post);
  await put(posts, activity);

  await commit(ready, "remove-comment", commenter);
  assert.equal(await read(comment), undefined);
  assert.equal(await read(activity), undefined);
  assert.equal(await read(report), undefined);
  assert.deepEqual(await read(post), { ...post, commentCount: 0 });
  assert.equal((await decision(ready, "remove-comment")).statusCode, 409);
  assert.equal((await read(post))?.commentCount, 0);

  // An owner replying to their own post has no social event. DynamoDB also
  // rejects a transaction with two condition checks on the same profile.
  const self = await seedReport("comment", creator);
  assert.equal(await read(self.activity), undefined);
  await commit(await review(self), "remove-comment");
  assert.equal(await read(self.comment), undefined);
  assert.equal((await read(self.post))?.commentCount, 0);
  console.log("Passed comment, activity and count rollback, atomic removal and replay.");
}

async function checkRestoration() {
  const fixture = await seedReport("post");
  const { post, report } = fixture;
  await assertIndexes(fixture, true);
  const hidden = await commit(await review(fixture), "hide-post");
  assert.equal(await read(report), undefined);
  assert.equal((await read(post))?.status, "HIDDEN");
  await assertIndexes(fixture, false);
  const restoration = await inspect({ caseId: hidden.caseId });
  assert.equal(restoration.status, "HIDDEN");
  await conflict(restoration, "restore-post", 409, () =>
    put(profiles, { ...creator.metadata, status: "SUSPENDED" }));
  assert.equal((await read(post))?.status, "HIDDEN");
  await assertIndexes(fixture, false);
  await put(profiles, creator.metadata);
  const restored = await commit(restoration, "restore-post");
  assert.equal(restored.sourceCaseId, hidden.caseId);
  const original = (await history()).find(row => row.caseId === hidden.caseId);
  assert.equal(original?.restoredByCaseId, restored.caseId);
  assert.equal((await decision(restoration, "restore-post")).statusCode, 409);
  const current = await read(post);
  assert.equal(current?.status, "READY");
  assert.equal(current?.version, post.version + 2);
  assert.equal(current?.createdAt, post.createdAt);
  await assertIndexes(fixture, true);
  console.log("Passed hide, restore, owner suspension, index queries and audit links.");
}

async function checkPrivateRestoration() {
  const fixture = await seedReport("post");
  // Older metadata has no explicit consent to appear in the global feed.
  await put(posts, {
    ...fixture.post, visibility: undefined, version: undefined, GSI2PK: undefined, GSI2SK: undefined
  });
  await assertIndexes(fixture, true, false);
  const hidden = await commit(await review(fixture), "hide-post");
  await assertIndexes(fixture, false);
  const restoration = await inspect({ caseId: hidden.caseId });
  assert.equal(restoration.visibility, "SIGNED_IN");
  await commit(restoration, "restore-post");
  await assertIndexes(fixture, true, false);
  const current = await read(fixture.post);
  assert.equal(current?.version, 2);
  assert.equal(current?.visibility, undefined);
  console.log("Passed legacy restoration without adding the post to discovery.");
}

async function checkPreview() {
  const fixture = await seedReport("preview");
  const { post, report } = fixture;
  const ready = await review(fixture);
  assert.equal(ready.publicPreview, post.publicPreview);
  assert.equal(ready.caption, undefined);
  assert.equal(ready.canShowMedia, false);
  // Force a collision on the notice key after the handler builds the real
  // transaction. The notice, decision and edit must commit together.
  let occupied: Key | undefined;
  await conflict(ready, "clear-preview", 409, async request => {
    const notice = request.TransactItems?.find(item => item.Put?.Item?.kind?.S === "MODERATION")?.Put?.Item;
    assert.ok(notice?.PK?.S && notice.SK?.S);
    occupied = { PK: notice.PK.S, SK: notice.SK.S };
    await put(posts, occupied);
  });
  assert.ok(occupied);
  assert.deepEqual(await read(occupied), occupied);
  assert.deepEqual(await read(post), post);
  assert.deepEqual(await read(report), report);
  await remove(occupied);
  const edited = { ...post, publicPreview: "Revised preview" };
  await conflict(ready, "clear-preview", 409, () => put(posts, edited));
  assert.deepEqual(await read(post), edited);
  assert.deepEqual(await read(report), report);
  assert.equal((await decision(ready, "clear-preview")).statusCode, 409);
  await commit(await review(fixture), "clear-preview");
  assert.equal(await read(report), undefined);
  const current = await read(post);
  assert.equal(current?.publicPreview, undefined);
  assert.equal(current?.version, post.version + 1);
  assert.equal(current?.caption, post.caption);
  assert.deepEqual(current?.media, post.media);
  await assertIndexes(fixture, true);
  console.log("Passed preview-only review, stale edit rejection and selective clearance.");
}

async function checkRace() {
  const fixture = await seedReport("comment");
  const [first, second] = await Promise.all([review(fixture), review(fixture, peer)]);
  const prior = await history();
  // Both workers must finish reading the original row before either commits.
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const timeout = setTimeout(release, 3_000);
  let writers = 0;
  beforeWrite = async () => {
    if (++writers === 2) release();
    await gate;
  };
  try {
    const results = await Promise.all([
      decision(first, "remove-comment"), decision(second, "remove-comment", peer)
    ]);
    assert.equal(writers, 2);
    assert.deepEqual(results.map(result => result.statusCode).sort(), [200, 409]);
  } finally {
    beforeWrite = undefined;
    clearTimeout(timeout);
    release();
  }
  const after = await history();
  assert.equal(after.length, prior.length + 1);
  const saved = after.find(item => item.postId === fixture.post.postId);
  assert.ok(saved);
  expectedNotices.set(saved.caseId, { saved, recipient: commenter });
  assert.equal((await read(fixture.post))?.commentCount, 0);
  assert.equal(await read(fixture.comment), undefined);
  assert.equal(await read(fixture.activity), undefined);
  assert.equal(await read(fixture.report), undefined);
  console.log("Passed simultaneous moderator decisions with exactly one commit.");
}

async function checkUnavailable() {
  const fixture = await seedReport("post");
  const saved = await commit(await review(fixture), "hide-post");
  const source = { caseId: saved.caseId };
  const approved = await inspect(source);
  const hidden = await read(fixture.post);
  assert.ok(hidden);
  for (const change of [
    { visibility: "MEMBERS" }, { version: hidden.version + 1 }, { status: "DELETED" },
    { createdAt: new Date(0).toISOString() }, undefined
  ]) {
    if (change) await put(posts, { ...hidden, ...change });
    else await remove(fixture.post);
    assert.deepEqual((await history())[0], { ...saved, unavailable: true });
    assert.equal((await invoke("POST /moderation/review", source, primary)).statusCode, 409);
    assert.equal((await decision(approved, "restore-post")).statusCode, 409);
    assert.deepEqual(await read(fixture.post), change ? { ...hidden, ...change } : undefined);
  }
  console.log("Passed changed, deleted and missing post checks on history, review and restore.");
  return saved.caseId;
}

async function checkOwnReplies() {
  const current = await seedReport("comment", primary);
  const legacy = await seedReport("comment", primary);
  await put(posts, { ...legacy.report, target: undefined });
  const missing = await seedReport("comment");
  await remove(missing.comment);
  await remove(missing.activity);
  const inbox = await api<Reports>("GET /moderation/reports");
  assert.deepEqual(inbox.reports.map(row => row.postId), [missing.post.postId]);
  const stale = await review(missing);
  assert.deepEqual(stale.actions, ["resolve"]);
  await commit(stale, "resolve");

  for (const fixture of [current, legacy]) {
    const saved = await commit(await review(fixture, peer), "remove-comment", primary, peer);
    assert.ok(!(await history()).some(row => row.caseId === saved.caseId));
  }
  console.log("Passed own-reply filtering on current and legacy reports, history and missing replies.");
}

async function checkHistoryCursor(oldestCaseId: string) {
  const route = "GET /moderation/decisions";
  const expected = await history(peer);
  assert.ok(expected.length < 20 && expected.at(-1)?.caseId === oldestCaseId);
  // Fill one page with real decisions. Keep an eligible hide on page one
  // and an unavailable hide on page two to exercise both batch reads.
  while (expected.length < 21) {
    const action = expected.length === 20 ? "hide-post" : "resolve";
    expected.unshift(await commit(await review(await seedReport("post")), action));
  }
  const first = await api<Decisions>(route, {}, peer);
  assert.equal(first.decisions.length, 20);
  const cursor = first.nextCursor;
  assert.ok(cursor);
  assert.equal((await invoke(route, { cursor }, primary)).statusCode, 409);
  const second = await api<Decisions>(route, { cursor }, peer);
  assert.deepEqual([...first.decisions, ...second.decisions], expected);
  assert.equal(second.decisions[0].unavailable, true);
  assert.equal(second.nextCursor, undefined);
  console.log("Passed moderator-bound history pages with current and unavailable restoration states.");
}

async function checkNotices() {
  const rows = await noticeRows();
  assert.deepEqual(rows.map(row => row.caseId).sort(), [...expectedNotices.keys()].sort());
  const events = new Map<string, object[]>();
  for (const { id, caseId, ...rest } of rows) {
    const { saved, recipient } = expectedNotices.get(caseId)!;
    const { action, postId, commentId, sourceCaseId, rationale, decidedAt } = saved;
    const recipientProfileId = recipient.user.profileId;
    assert.match(id, activityIdPattern);
    assert.ok(!expectedNotices.has(id), "Activity pagination must not reveal a case ID");
    const event = {
      kind: "MODERATION", action, postId, rationale, createdAt: decidedAt,
      ...(commentId && { commentId }), ...(sourceCaseId && { sourceCaseId })
    };
    // Exact field sets exclude all actors, reporters, content and audit markers.
    assert.deepEqual(rest, {
      ...inboxKey(recipientProfileId, id), recipientProfileId,
      ...event, expiresAt: Math.floor(Date.parse(decidedAt) / 1000) + 60 * 86400
    });
    const inbox = events.get(recipientProfileId) ?? [];
    const pointer = { PK: "PROFILE#" + recipientProfileId, SK: "NOTICE#" + id };
    assert.deepEqual(await read(pointer), { ...pointer, expiresAt: rest.expiresAt });
    inbox.unshift({ ...event, caseId, id, read: false });
    events.set(recipientProfileId, inbox);
  }
  const activity = (viewer: typeof creator, query: object, throughId?: string) =>
    activityHandler({
      routeKey: throughId ? "PUT /me/activity/read" : "GET /me/activity",
      requestContext: { authorizer: { lambda: viewer.user } },
      queryStringParameters: query, body: throughId && JSON.stringify({ throughId })
    } as unknown as APIGatewayProxyEventV2);
  for (const viewer of actors) {
    const legacy = await activity(viewer, {});
    assert.equal(legacy.statusCode, 200);
    assert.deepEqual(JSON.parse(legacy.body!), { events: [] });
    const page = await activity(viewer, { notices: "1" });
    assert.equal(page.statusCode, 200);
    assert.equal(page.headers?.["cache-control"], "private, no-store");
    assert.deepEqual(JSON.parse(page.body!), { events: events.get(viewer.user.profileId) ?? [] });
    const direct = await activity(viewer, { notices: "only" });
    assert.equal(direct.statusCode, 200);
    assert.deepEqual(JSON.parse(direct.body!), JSON.parse(page.body!));
  }
  const newest = rows.at(-1)!;
  const { recipient } = expectedNotices.get(newest.caseId)!;
  // Even a copied row in the wrong partition must fail recipient validation.
  const copied = { ...newest, ...inboxKey(reporter.user.profileId, newest.id) };
  await put(posts, copied);
  const wrongInbox = await activity(reporter, { notices: "1" });
  assert.deepEqual(JSON.parse(wrongInbox.body!), { events: [] });
  const misplaced = { PK: copied.PK, SK: "NOTICE#" + newest.id, expiresAt: newest.expiresAt };
  await put(posts, misplaced);
  const direct = await activity(reporter, { notices: "only" });
  assert.deepEqual(JSON.parse(direct.body!), { events: [] });
  await remove(misplaced);
  assert.equal((await activity(reporter, {}, newest.id)).statusCode, 404);
  await remove(copied);
  assert.equal((await activity(recipient, {}, newest.id)).statusCode, 200);
  const marked = await activity(recipient, { notices: "1" });
  assert.equal(JSON.parse(marked.body!).events[0].read, true);
  assert.deepEqual(JSON.parse((await activity(recipient, { notices: "only" })).body!), JSON.parse(marked.body!));
  console.log("Passed exactly-once private notices, recipient-only read updates and legacy activity.");
}

async function checkCursor() {
  // A sparse filter can legitimately leave the first physical page empty.
  const queued = [];
  for (let i = 0; i < 21; i++) queued.push((await seedReport("post")).report);
  const final = queued.reduce((last, report) => report.SK > last.SK ? report : last);
  const reason = "rights";
  await put(posts, { ...final, reason });
  const route = "GET /moderation/reports";
  const first = await api<Reports>(route, { reason });
  assert.deepEqual(first.reports, []);
  const cursor = first.nextCursor;
  assert.ok(cursor);
  assert.equal((await invoke(route, { cursor }, primary)).statusCode, 409);
  assert.equal((await invoke(route, { cursor, reason }, peer)).statusCode, 409);
  const second = await api<Reports>(route, { cursor, reason });
  assert.deepEqual(second.reports.map(row => row.postId), [final.postId]);
  assert.equal(second.nextCursor, undefined);
  console.log("Passed sparse pagination, filter binding and moderator-bound cursors.");
}

try {
  for (const table of [users, profiles, posts]) await createTable(table);
  await seedActors();
  const oldest = await checkUnavailable();
  await checkAccessAndResolve();
  await checkComment();
  await checkRestoration();
  await checkPrivateRestoration();
  await checkPreview();
  await checkRace();
  await checkOwnReplies();
  assert.deepEqual((await api<Reports>("GET /moderation/reports")).reports, []);
  await checkHistoryCursor(oldest);
  await checkNotices();
  await checkCursor();
} finally {
  beforeWrite = undefined;
  try {
    await Promise.all(created.map(TableName => db.send(new DeleteTableCommand({ TableName }))));
  } finally {
    db.destroy();
  }
}
