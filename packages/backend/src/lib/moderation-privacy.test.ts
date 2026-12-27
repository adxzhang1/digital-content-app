import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { type TestContext } from "node:test";
import { BatchGetCommand, GetCommand, QueryCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "./dynamodb.js";
import { decide } from "./moderation-decision.js";
import { listDecisions, listReports, selection } from "./moderation-queue.js";
import { inspect, loadReview } from "./moderation-review.js";
import type { Moderator } from "./moderator.js";
import { reportKey } from "./reports.js";
import { readReference, reference, StaleReview } from "./review-reference.js";

process.env.PROFILES_TABLE_NAME = "profiles";
const table = "posts";
const createdAt = "2026-01-01T00:00:00.000Z";
type Row = Record<string, unknown>;

function moderator(userId = "reviewer", profileId = "reviewer-profile"): Moderator {
  return { user: { userId, profileId, firebaseUid: "test" }, key: randomBytes(32), checks: [] };
}

function fixture(t: TestContext, target?: "post" | "comment" | "preview") {
  const mod = moderator();
  const commentId = target === "comment" ? "reply" : undefined;
  const report = {
    ...reportKey("post", "reporter", commentId), createdAt, postId: "post", profileId: "creator",
    reporterId: "reporter", reason: "other", target, commentId
  };
  const image = {
    position: 0, mediaId: "photo", type: "IMAGE",
    processedKey: "posts/processed/images-v2/creator/post/first/0.jpg"
  };
  const post = {
    postId: "post", profileId: "creator", status: "READY", version: 2, createdAt,
    caption: "restricted text", visibility: "MEMBERS", publicPreview: "public", media: [image]
  };
  const comment = { commentId, profileId: "writer", body: "private reply", createdAt };
  const profiles: Record<string, Row | undefined> = {
    "PROFILE#creator": { profileId: "creator", username: "artist" },
    "PROFILE#writer": { profileId: "writer", username: "writer" }
  };
  const archive: Row[] = [];
  const queries: QueryCommand[] = [];
  const reads: GetCommand[] = [];
  const batches: BatchGetCommand[] = [];
  const writes: TransactWriteCommand[] = [];
  const state: { last?: { PK: string; SK: string }; missing?: boolean } = {};
  const reports: Row[] = [report];
  t.mock.method(documentClient, "send", async (cmd: BatchGetCommand | GetCommand | QueryCommand | TransactWriteCommand) => {
    if (cmd instanceof TransactWriteCommand) {
      writes.push(cmd);
      const item = cmd.input.TransactItems?.find(row => row.Put)?.Put?.Item;
      assert.ok(item);
      archive.push(item);
      return {};
    }
    if (cmd instanceof BatchGetCommand) {
      batches.push(cmd);
      const batch = cmd.input.RequestItems!.posts;
      assert.equal(batch.ConsistentRead, true);
      assert.ok(batch.Keys!.length <= 20);
      const fields = batch.ProjectionExpression!.split(", ").map(key => batch.ExpressionAttributeNames![key]);
      const metadata = batch.Keys![0].SK === "METADATA";
      assert.deepEqual(fields, metadata
        ? ["PK", "SK", "status", "version", "postId", "createdAt", "profileId", "visibility"]
        : ["PK", "SK", "commentId", "profileId"]);
      const row: Row = { PK: "POST#post", SK: metadata ? "METADATA" : "COMMENT#reply", ...(metadata ? post : comment) };
      const projected = Object.fromEntries(fields.map(name => [name, row[name]]));
      const found = batch.Keys!.some(key => key.PK === row.PK && key.SK === row.SK);
      return { Responses: { posts: found && !state.missing ? [projected] : [] } };
    }
    assert.equal(cmd.input.ConsistentRead, true);
    if (cmd instanceof QueryCommand) {
      queries.push(cmd);
      return cmd.input.ExpressionAttributeValues?.[":open"]
        ? { Items: reports, LastEvaluatedKey: state.last }
        : { Items: archive, LastEvaluatedKey: state.last };
    }
    reads.push(cmd);
    const { PK, SK } = cmd.input.Key!;
    if (PK === "MODERATION#CLOSED") return { Item: archive.find(item => item.SK === SK) };
    if (PK === "MODERATION#OPEN") return { Item: report };
    if (PK === "POST#post") return { Item: SK === "METADATA" ? post : comment };
    assert.equal(cmd.input.TableName, "profiles");
    return { Item: profiles[PK] };
  });
  const reportToken = async () => (await listReports(table, mod, {})).reports[0].reportToken;
  const review = async () => inspect(table, mod, { reportToken: await reportToken() });
  return { mod, post, comment, image, profiles, archive, reports, queries, reads, batches, writes, state, reportToken, review };
}

test("the inbox excludes own replies before returning any reason or reference and preserves pagination", async t => {
  const db = fixture(t, "comment");
  const own = moderator("another-user", "writer");
  db.reports.push({
    ...db.reports[0], ...reportKey("post", "another", "reply"), reporterId: "another", target: undefined
  });
  db.state.last = reportKey("post", "another", "reply");
  const first = await listReports(table, own, { target: "comment" });
  assert.deepEqual(first.reports, []);
  assert.ok(first.nextCursor);
  assert.equal(db.batches.length, 1);
  assert.deepEqual(db.batches[0].input.RequestItems!.posts.Keys, [{ PK: "POST#post", SK: "COMMENT#reply" }]);
  await listReports(table, own, { target: "comment", cursor: first.nextCursor });
  assert.deepEqual(db.queries.at(-1)?.input.ExclusiveStartKey, db.state.last);
  assert.equal((await listReports(table, db.mod, {})).reports.length, 2);
  assert.equal(db.reads.length, 0);
  const before = db.batches.length;
  assert.deepEqual((await listReports(table, own, { target: "post" })).reports, []);
  assert.equal(db.batches.length, before);
});

test("replies are matched by both post and comment key, including stale reports", async t => {
  const db = fixture(t, "comment");
  const own = moderator("another-user", "writer");
  db.reports.push({
    ...db.reports[0], ...reportKey("other", "reporter", "reply"), postId: "other"
  });
  const page = await listReports(table, own, {});
  assert.deepEqual(page.reports.map(row => row.postId), ["other"]);
  assert.doesNotMatch(JSON.stringify(page), /writer|private reply|reporterId/);
});

for (const target of ["post", "comment", "preview"] as const) {
  test(`inactive creators make ${target} reports resolve-only and redact all text`, async t => {
    const db = fixture(t, target);
    const prior = await db.review();
    const action = target === "post" ? "hide-post" : target === "comment" ? "remove-comment" : "clear-preview";
    assert.ok(prior.actions.includes(action));
    db.profiles["PROFILE#creator"]!.status = "SUSPENDED";
    const unavailable = await db.review();
    assert.equal(unavailable.status, "MISSING");
    assert.equal(unavailable.canShowMedia, false);
    assert.deepEqual(unavailable.actions, ["resolve"]);
    for (const name of ["caption", "comment", "media", "visibility", "author", "publicPreview"]) {
      assert.equal(Object.hasOwn(unavailable, name), false);
    }
    await assert.rejects(decide(table, db.mod, {
      reviewToken: prior.reviewToken, action, rationale: "spam", confirm: true
    }), StaleReview);
    assert.equal(db.writes.length, 0);
  });
}

test("an inactive commenter stays private and each distinct author is guarded once at commit", async t => {
  const db = fixture(t, "comment");
  db.profiles["PROFILE#writer"]!.deletedAt = createdAt;
  const removed = await db.review();
  assert.deepEqual(removed.actions, ["resolve"]);
  assert.equal(removed.comment, undefined);
  delete db.profiles["PROFILE#writer"]!.deletedAt;
  for (const author of ["writer", "creator"]) {
    db.comment.profileId = author;
    const { reviewToken } = await db.review();
    await decide(table, db.mod, { reviewToken, action: "remove-comment", rationale: "spam", confirm: true });
    const checks = db.writes.at(-1)!.input.TransactItems!
      .filter(item => item.ConditionCheck?.TableName === "profiles")
      .map(item => item.ConditionCheck!);
    assert.deepEqual(checks.map(item => item.Key!.PK), author === "writer"
      ? ["PROFILE#creator", "PROFILE#writer"] : ["PROFILE#creator"]);
    for (const check of checks) assert.match(check.ConditionExpression!, /attribute_not_exists\(deletedAt\)/);
  }
  const history = await listDecisions(table, moderator("other", "writer"), {});
  assert.deepEqual(history.decisions.map(row => row.caseId), [db.archive[1].caseId]);
});

test("ambiguous old reports never read or compare a restricted caption in the web workflow", async t => {
  const db = fixture(t);
  const review = await db.review();
  assert.deepEqual(review.actions, ["resolve"]);
  assert.equal(review.publicPreview, "public");
  assert.equal(review.caption, undefined);
  assert.equal(review.canShowMedia, false);
  await decide(table, db.mod, {
    reviewToken: review.reviewToken, action: "resolve", rationale: "unavailable", confirm: true
  });
  for (const cmd of db.reads.filter(cmd => cmd.input.Key!.PK === "POST#post")) {
    assert.doesNotMatch(cmd.input.ProjectionExpression!, /caption|media/i);
  }
  const items = db.writes[0].input.TransactItems!;
  assert.match(items[0].Delete!.ConditionExpression!, /attribute_not_exists\(#target\)/);
  assert.doesNotMatch(JSON.stringify(items), /caption|restricted text|processedKey/i);
});

test("an ambiguous report without a public preview cannot identify the author or request media", async t => {
  const db = fixture(t);
  db.post.publicPreview = "";
  const review = await db.review();
  assert.equal(review.status, "MISSING");
  assert.deepEqual(review.actions, ["resolve"]);
  assert.equal(review.canShowMedia, false);
  assert.equal(review.author, undefined);
  assert.equal(review.visibility, undefined);
  await assert.rejects(inspect(table, db.mod, {
    reportToken: await db.reportToken(), includeMedia: true
  }), StaleReview);
  assert.equal(db.reads.some(read => read.input.TableName === "profiles"), false);
});

test("replacing a reviewed asset invalidates the media review even at an unchanged version", async t => {
  const db = fixture(t, "post");
  const source = await readReference(db.mod, "report", await db.reportToken(), selection);
  const { version } = await loadReview(table, db.mod, source, true);
  const reviewToken = await reference(db.mod, "decision", { source, version, withMedia: true });
  db.image.processedKey = "posts/processed/images-v2/creator/post/replacement/0.jpg";
  await assert.rejects(decide(table, db.mod, {
    reviewToken, action: "hide-post", rationale: "spam", confirm: true
  }), StaleReview);
  assert.equal(db.writes.length, 0);
});

test("history adds only an availability hint when the original hidden post no longer matches", async t => {
  const db = fixture(t, "post");
  const { reviewToken } = await db.review();
  const { decision } = await decide(table, db.mod, {
    reviewToken, action: "hide-post", rationale: "unsafe", confirm: true
  });
  const hidden = { ...db.post, status: "HIDDEN", version: db.post.version + 1 };
  const other = moderator("peer");
  const history = async () => (await listDecisions(table, other, {})).decisions;
  Object.assign(db.post, hidden);
  assert.deepEqual(await history(), [decision]);
  const unavailable = [{ ...decision, unavailable: true }];
  db.state.missing = true;
  assert.deepEqual(await history(), unavailable);
  db.state.missing = false;
  for (const change of [
    { status: "DELETED" }, { status: "READY" }, { version: 47 }, { postId: "other" },
    { profileId: "someone-else" }, { createdAt: "2025-01-01T00:00:00Z" }, { visibility: "PUBLIC" }
  ]) {
    Object.assign(db.post, hidden, change);
    assert.deepEqual(await history(), unavailable);
  }
  const restoredByCaseId = "01980000-0000-7000-8000-000000000001";
  db.archive[0].restoredByCaseId = restoredByCaseId;
  const previous = db.batches.length;
  assert.deepEqual(await history(), [{ ...decision, restoredByCaseId }]);
  assert.equal(db.batches.length, previous);
});

test("history and restoration exclude the reporter and creator, including fully filtered pages", async t => {
  const db = fixture(t, "post");
  const { reviewToken } = await db.review();
  const { decision } = await decide(table, db.mod, {
    reviewToken, action: "hide-post", rationale: "spam", confirm: true
  });
  db.post.status = "HIDDEN";
  db.post.version++;
  const source = { caseId: decision.caseId };
  const other = moderator("peer");
  assert.deepEqual((await listDecisions(table, other, {})).decisions, [decision]);
  assert.doesNotMatch(JSON.stringify(decision), /Conflict|originalVisibility|reviewerId|profileId/);
  assert.doesNotMatch(JSON.stringify(db.archive), /reporter|restricted text/);
  db.state.last = { PK: "MODERATION#CLOSED", SK: String(db.archive[0].SK) };
  for (const excluded of [moderator("reporter"), moderator("other", "creator")]) {
    const { decisions, nextCursor } = await listDecisions(table, excluded, {});
    assert.deepEqual(decisions, []);
    assert.ok(nextCursor);
    await listDecisions(table, excluded, { cursor: nextCursor });
    assert.deepEqual(db.queries.at(-1)!.input.ExclusiveStartKey, db.state.last);
    await assert.rejects(inspect(table, excluded, source), StaleReview);
  }
  db.post.visibility = "PUBLIC";
  await assert.rejects(inspect(table, other, source), StaleReview);
  db.post.visibility = "MEMBERS";
  const restoration = await inspect(table, other, source);
  await decide(table, other, {
    reviewToken: restoration.reviewToken, action: "restore-post", rationale: "appeal", confirm: true
  });
  assert.equal((await listDecisions(table, moderator("reporter"), {})).decisions.length, 0);
});
