import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { type TestContext } from "node:test";
import { GetCommand, QueryCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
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
  const writes: TransactWriteCommand[] = [];
  const state: { last?: { PK: string; SK: string } } = {};
  t.mock.method(documentClient, "send", async (cmd: GetCommand | QueryCommand | TransactWriteCommand) => {
    if (cmd instanceof TransactWriteCommand) {
      writes.push(cmd);
      const item = cmd.input.TransactItems?.find(row => row.Put)?.Put?.Item;
      assert.ok(item);
      archive.push(item);
      return {};
    }
    assert.equal(cmd.input.ConsistentRead, true);
    if (cmd instanceof QueryCommand) {
      queries.push(cmd);
      return cmd.input.ExpressionAttributeValues?.[":open"]
        ? { Items: [report] }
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
  return { mod, post, comment, image, profiles, archive, queries, reads, writes, state, reportToken, review };
}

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
