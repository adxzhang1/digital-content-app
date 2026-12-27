import assert from "node:assert/strict";
import test from "node:test";
import { type DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import {
  decisionItems, postGuard, readReview, readTarget, reportRow, type Post, type Report
} from "./moderation.js";
import { reportKey } from "./reports.js";

const table = "posts";
const now = "2026-12-20T00:00:00Z";
const archive = { PK: "MODERATION#CLOSED", SK: "CASE#one" };
const preview: Report = {
  ...reportKey("p1", "u1"), postId: "p1", profileId: "owner", reporterId: "u1",
  createdAt: now, reason: "spam", target: "preview"
};
const reply: Report = {
  ...preview, ...reportKey("p1", "u1", "c1"), commentId: "c1", target: "comment"
};
const post: Post = {
  postId: "p1", profileId: "owner", createdAt: now, status: "READY", version: 7,
  visibility: "FOLLOWERS", publicPreview: "Public line", caption: "Private caption",
  media: [{ mediaId: "m1", position: 0, processedKey: "restricted.jpg" }]
};
const comment = { commentId: "c1", profileId: "author", createdAt: now, body: "Reply" };

function fixture() {
  const reads: GetCommand[] = [];
  const db = {
    async send(command: GetCommand) {
      assert.ok(command instanceof GetCommand);
      assert.equal(command.input.ConsistentRead, true);
      assert.equal(command.input.TableName, table);
      reads.push(command);
      // Simulate an overly broad response. Parsing must still enforce the projection.
      return { Item: command.input.Key?.SK === "METADATA" ? post : comment };
    }
  } as unknown as DynamoDBDocumentClient;
  return { db, reads };
}

test("rejects inconsistent targets, aliases and malformed identifiers before any read", async () => {
  const { db, reads } = fixture();
  for (const invalid of [
    { ...preview, target: "comment" }, { ...reply, target: "preview" }, { ...reply, target: "post" },
    { ...reply, target: "video" }, { ...preview, SK: reply.SK }, { ...preview, reporterId: "u2" }
  ]) assert.equal(reportRow.safeParse(invalid).success, false);
  await assert.rejects(readReview(db, table, { ...preview, SK: "other" }));
  await assert.rejects(readTarget(db, table, { ...preview, target: "comment" }));
  await assert.rejects(readTarget(db, table, { ...preview, profileId: "x#y" }));
  assert.equal(reads.length, 0);
});

test("preview review requests only the public line and audience and guards both during removal", async () => {
  const { db, reads } = fixture();
  const reviewed = await readReview(db, table, preview, true);
  assert.equal(reads.length, 1);
  assert.match(reads[0].input.ProjectionExpression!, /publicPreview/);
  assert.doesNotMatch(JSON.stringify(reads[0].input), /caption|media/i);
  assert.equal(reviewed.post?.visibility, post.visibility);
  assert.equal(reviewed.post?.publicPreview, post.publicPreview);
  assert.doesNotMatch(JSON.stringify(reviewed), /caption|media/i);
  const items = decisionItems(table, preview, reviewed, "clear-preview", archive, now);
  assert.equal(items.length, 3);
  const [{ Delete }, { Put }, { Update }] = items;
  assert.match(Delete!.ConditionExpression!, /#target = :target/);
  assert.equal(Delete?.ExpressionAttributeValues?.[":target"], "preview");
  assert.equal(Delete?.ExpressionAttributeNames?.["#target"], "target");
  assert.deepEqual(Put?.Item, archive);
  assert.match(Update!.ConditionExpression!, /#version = :version/);
  assert.match(Update!.ConditionExpression!, /#visibility = :visibility/);
  assert.match(Update!.ConditionExpression!, /publicPreview = :preview/);
  assert.equal(Update?.ExpressionAttributeValues?.[":status"], "READY");
  assert.equal(Update?.ExpressionAttributeValues?.[":preview"], post.publicPreview);
  assert.equal(Update?.ExpressionAttributeValues?.[":visibility"], post.visibility);
  assert.equal(Update?.ExpressionAttributeValues?.[":version"], post.version);
  assert.match(Update!.UpdateExpression!, /^SET updatedAt = :now, #version = .*\+ :one REMOVE publicPreview$/);
  assert.doesNotMatch(JSON.stringify(items), /caption|media|GSI|HIDDEN/i);
});

test("decisions reject missing, malformed or out-of-scope targets and ownership changes", () => {
  for (const change of [
    { publicPreview: undefined }, { publicPreview: "" }, { publicPreview: "bad\nline" },
    { visibility: "PUBLIC" }, { visibility: undefined }, { status: "HIDDEN" as const },
    { profileId: "someone_else" }, { postId: "other" }
  ]) {
    assert.throws(() => decisionItems(table, preview, { post: { ...post, ...change } }, "clear-preview", archive, now));
  }
  assert.throws(() => decisionItems(table, preview, {}, "clear-preview", archive, now));
  assert.throws(() => decisionItems(table, preview, { post }, "hide-post", archive, now));
  assert.throws(() => decisionItems(table, { ...preview, target: "post" }, { post }, "clear-preview", archive, now));
  assert.throws(() => decisionItems(table, reply, { post, comment }, "hide-post", archive, now));
  assert.throws(() => decisionItems(table, reply, { post, comment: { ...comment, commentId: "c2" } },
    "remove-comment", archive, now));
});

test("comment decisions guard the exact reply and never request its parent's content", async () => {
  const { db, reads } = fixture();
  const reviewed = await readReview(db, table, reply, true);
  assert.equal(reads.length, 2);
  assert.deepEqual(reviewed.comment, comment);
  const items = decisionItems(table, reply, reviewed, "remove-comment", archive, now);
  assert.equal(items[0].Delete?.ExpressionAttributeValues?.[":target"], "comment");
  assert.equal(items[3].Delete?.ExpressionAttributeValues?.[":text"], comment.body);
  assert.doesNotMatch(JSON.stringify([reads.map(read => read.input), reviewed, items]), /caption|media|publicPreview/i);
});

test("only explicit post review can request raw media and guard it for restoration", async () => {
  const { db, reads } = fixture();
  const target = { postId: post.postId, profileId: post.profileId, target: "post" as const };
  const minimal = await readTarget(db, table, target);
  assert.equal(minimal.post?.caption, post.caption);
  assert.equal(minimal.post?.media, undefined);
  const legacy = await readReview(db, table, { ...preview, target: undefined }, true);
  assert.equal(legacy.post?.media, undefined);
  const full = await readTarget(db, table, target, true);
  assert.match(reads[2].input.ProjectionExpression!, /#media/);
  assert.deepEqual(full.post?.media, post.media);
  const guard = postGuard(table, target, full.post);
  assert.deepEqual(guard.ExpressionAttributeValues?.[":media"], post.media);
  assert.equal(guard.ExpressionAttributeValues?.[":caption"], post.caption);
  assert.equal(guard.ExpressionAttributeValues?.[":visibility"], post.visibility);
  const old = postGuard(table, target, { ...post, caption: undefined, visibility: undefined, media: undefined });
  assert.match(old.ConditionExpression, /attribute_not_exists\(caption\)/);
  assert.match(old.ConditionExpression, /attribute_not_exists\(#visibility\)/);
  assert.doesNotMatch(old.ConditionExpression, /media/);
});
