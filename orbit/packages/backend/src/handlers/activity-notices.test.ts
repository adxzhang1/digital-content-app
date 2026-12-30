import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { BatchGetCommand, GetCommand, QueryCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { v7 as uuidv7 } from "uuid";
import { activityIdPattern, inboxKey, newActivity, readKey } from "../lib/activity.js";
import { documentClient } from "../lib/dynamodb.js";
import { decide } from "../lib/moderation-decision.js";
import { noticeWrites } from "../lib/moderation-notice.js";
import { listReports } from "../lib/moderation-queue.js";
import { inspect } from "../lib/moderation-review.js";
import { reportKey } from "../lib/reports.js";

Object.assign(process.env, {
  POSTS_TABLE_NAME: "posts", PROFILES_TABLE_NAME: "profiles", SUBSCRIPTIONS_TABLE_NAME: "subscriptions",
  MEDIA_BASE_URL: "https://cdn.test", MEDIA_SIGNING_KEY_PAIR_ID: "test",
  MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME: "test"
});
const { handler } = await import("./activity.js");
const now = new Date().toISOString();
type Row = Record<string, unknown>;

test("each web decision writes exactly one private notice to the affected author unless dismissed", async t => {
  const mod = {
    user: { firebaseUid: "uid", userId: "reviewer", profileId: "moderator" }, key: randomBytes(32), checks: []
  };
  const post = {
    postId: "work", profileId: "creator", createdAt: now, status: "READY", version: 1,
    visibility: "MEMBERS", publicPreview: "Preview", caption: "Private"
  };
  const comment = {
    PK: "POST#work", SK: "COMMENT#reply", commentId: "reply", profileId: "writer", createdAt: now, body: "Text"
  };
  const writes: TransactWriteCommand[] = [];
  let report: Row;
  let hidden: Row | undefined;
  t.mock.method(documentClient, "send", async (cmd: QueryCommand | BatchGetCommand | GetCommand | TransactWriteCommand) => {
    if (cmd instanceof QueryCommand) return { Items: [report] };
    if (cmd instanceof BatchGetCommand) return { Responses: { posts: [comment] } };
    if (cmd instanceof GetCommand) {
      const { PK, SK } = cmd.input.Key!;
      if (PK === "MODERATION#OPEN") return { Item: report };
      if (PK === "MODERATION#CLOSED") return { Item: hidden };
      if (PK === comment.PK) return { Item: SK === comment.SK ? comment : post };
      assert.equal(cmd.input.TableName, "profiles");
      return { Item: { profileId: PK.slice(8), username: "author" } };
    }
    assert.ok(cmd instanceof TransactWriteCommand);
    writes.push(cmd);
    return {};
  });

  for (const action of ["resolve", "remove-comment", "clear-preview", "hide-post", "restore-post"] as const) {
    const commentId = action === "remove-comment" ? comment.commentId : undefined;
    report = {
      ...reportKey(post.postId, "reporter", commentId), createdAt: now,
      postId: post.postId, profileId: post.profileId, reporterId: "reporter", reason: "other",
      target: commentId ? "comment" : action === "clear-preview" ? "preview" : "post", commentId
    };
    const source = action === "restore-post"
      ? { caseId: String(hidden?.caseId) }
      : { reportToken: (await listReports("posts", mod, {})).reports[0].reportToken };
    const { reviewToken } = await inspect("posts", mod, source);
    const rationale = action === "resolve" ? "duplicate" : action === "restore-post" ? "appeal" : "rights";
    const { decision } = await decide("posts", mod, { reviewToken, action, rationale, confirm: true });
    const items = writes.at(-1)!.input.TransactItems!;
    const puts = items.flatMap(item => item.Put ?? []);
    assert.equal(puts[0].Item?.PK, "MODERATION#CLOSED");
    assert.equal(puts.length, action === "resolve" ? 1 : 3);
    if (action === "resolve") continue;
    const notice = puts[1].Item!;
    const recipientProfileId = commentId ? "writer" : "creator";
    assert.equal(items.at(-1)!.Put, puts[2]);
    assert.deepEqual(puts[2].Item, {
      PK: "PROFILE#" + recipientProfileId, SK: "NOTICE#" + notice.id, expiresAt: notice.expiresAt
    });
    assert.equal(puts[2].ConditionExpression, "attribute_not_exists(PK)");
    assert.equal(puts[1].ConditionExpression, "attribute_not_exists(PK)");
    assert.match(notice.id, activityIdPattern);
    assert.notEqual(notice.id, decision.caseId);
    assert.deepEqual(notice, {
      ...inboxKey(recipientProfileId, notice.id), recipientProfileId, kind: "MODERATION",
      id: notice.id, caseId: decision.caseId, createdAt: decision.decidedAt,
      expiresAt: Math.floor(Date.parse(decision.decidedAt) / 1000) + 60 * 86400,
      action, rationale, postId: post.postId, ...(commentId && { commentId }),
      ...(action === "restore-post" && { sourceCaseId: hidden?.caseId })
    });
    if (action === "hide-post") {
      hidden = puts[0].Item;
      post.status = "HIDDEN";
      post.version++;
    }
  }
  assert.equal(writes.length, 5);
});

function fixture() {
  return noticeWrites("posts", "writer", {
    caseId: uuidv7(), action: "remove-comment", rationale: "rights", target: "comment",
    postId: "work", commentId: "reply", reason: "other", reportedAt: now, decidedAt: now
  })[0].Put.Item;
}

const request = (notices?: string, profileId = "writer") => ({
  routeKey: "GET /me/activity",
  requestContext: { authorizer: { lambda: { firebaseUid: "uid", userId: "user", profileId } } },
  queryStringParameters: { notices }
}) as unknown as APIGatewayProxyEventV2;

test("opt-in notices require the correct inbox, strict fields and lifetime without actor or post reads", async t => {
  const notice = fixture();
  let batches = 0;
  t.mock.method(documentClient, "send", async (cmd: QueryCommand | BatchGetCommand) => {
    if (cmd instanceof QueryCommand) {
      assert.equal(cmd.input.ConsistentRead, true);
      const expired = new Date(Date.now() - 61 * 86400_000).toISOString();
      return {
        Items: [
          notice, { ...notice, recipientProfileId: "other" }, { ...notice, PK: "PROFILE#other" },
          { ...notice, SK: "ACTIVITY#" + uuidv7() }, { ...notice, reviewerId: "secret" },
          { ...notice, expiresAt: Math.floor(Date.parse(expired) / 1000) + 60 * 86400, createdAt: expired },
          { ...notice, caseId: notice.id }, { ...notice, rationale: "duplicate" }, { ...notice, action: "resolve" },
          { ...notice, sourceCaseId: uuidv7() }, { ...notice, commentId: undefined }
        ],
        LastEvaluatedKey: inboxKey("writer", notice.id)
      };
    }
    assert.ok(cmd instanceof BatchGetCommand);
    assert.deepEqual(cmd.input.RequestItems?.posts.Keys, [readKey("writer")]);
    batches++;
    return { Responses: { posts: [] } };
  });
  for (const input of [request(), request("0"), request("true"), request("1", "stranger")]) {
    assert.deepEqual(JSON.parse((await handler(input)).body!).events, []);
  }
  assert.equal(batches, 0);
  const result = await handler(request("1"));
  assert.equal(result.headers?.["cache-control"], "private, no-store");
  assert.deepEqual(JSON.parse(result.body!), {
    nextCursor: notice.id,
    events: [{
      id: notice.id, caseId: notice.caseId, kind: "MODERATION", action: "remove-comment",
      rationale: "rights", createdAt: now, postId: "work", commentId: "reply", read: false
    }]
  });
  assert.equal(batches, 1);
});

test("direct notices use a bounded owner-only query, skip expired pointers and share the read watermark", async t => {
  const older = fixture();
  const newer = fixture();
  const cursor = uuidv7();
  const index = (id: string) => ({ PK: "PROFILE#writer", SK: "NOTICE#" + id });
  const pointer = (id: string) => ({ ...index(id), expiresAt: newer.expiresAt });
  const stranger = { ...fixture(), recipientProfileId: "other" };
  let batches = 0;
  t.mock.method(documentClient, "send", async (cmd: QueryCommand | BatchGetCommand) => {
    if (cmd instanceof QueryCommand) {
      assert.equal(cmd.input.ConsistentRead, true);
      assert.equal(cmd.input.Limit, 24);
      assert.equal(cmd.input.ScanIndexForward, false);
      assert.deepEqual(cmd.input.ExclusiveStartKey, index(cursor));
      assert.deepEqual(cmd.input.ExpressionAttributeValues, { ":owner": "PROFILE#writer", ":prefix": "NOTICE#" });
      return {
        Items: [
          pointer(newer.id), pointer(older.id), pointer(stranger.id),
          { ...pointer(uuidv7()), expiresAt: 1 }, { ...pointer(uuidv7()), PK: "PROFILE#other" },
          pointer("invalid")
        ],
        LastEvaluatedKey: index(older.id)
      };
    }
    assert.ok(cmd instanceof BatchGetCommand);
    assert.deepEqual(cmd.input.RequestItems?.posts.Keys, [
      readKey("writer"), ...[newer, older, stranger].map(item => inboxKey("writer", item.id))
    ]);
    batches++;
    return { Responses: { posts: [
      older, stranger, fixture(), newer, { ...readKey("writer"), throughId: older.id }
    ] } };
  });
  const result = await handler({
    ...request("only"), queryStringParameters: { notices: "only", cursor, profileId: "other" }
  });
  assert.equal(result.headers?.["cache-control"], "private, no-store");
  const { events, nextCursor } = JSON.parse(result.body!);
  assert.equal(nextCursor, older.id);
  assert.deepEqual(events.map((row: Row) => [row.caseId, row.read]), [[newer.caseId, false], [older.caseId, true]]);
  assert.equal(batches, 1);
});

test("the same monotonic watermark and descending order apply across follows and decisions", async t => {
  const older = fixture();
  const actor = { firebaseUid: "uid", userId: "actor", profileId: "artist" };
  const follow = newActivity(actor, "writer", { kind: "FOLLOW" }).writes[0].Put.Item;
  const newer = fixture();
  let throughId = follow.id;
  t.mock.method(documentClient, "send", async (cmd: QueryCommand | BatchGetCommand | TransactWriteCommand) => {
    if (cmd instanceof QueryCommand) return { Items: [newer, follow, older] };
    if (cmd instanceof TransactWriteCommand) {
      const check = cmd.input.TransactItems![0].ConditionCheck!;
      assert.deepEqual(check.Key, inboxKey("writer", newer.id));
      assert.match(check.ConditionExpression!, /recipientProfileId = :recipient/);
      assert.equal(check.ExpressionAttributeValues![":recipient"], "writer");
      throughId = newer.id;
      return {};
    }
    const table = Object.keys(cmd.input.RequestItems!)[0];
    return { Responses: { [table]: table === "profiles"
      ? [{ PK: "PROFILE#artist", SK: "METADATA", ...actor, username: "artist", displayName: "Artist" }]
      : table === "subscriptions"
        ? [{ PK: "USER#actor", SK: "SUBSCRIPTION#writer", status: "ACTIVE", activityId: follow.id }]
        : [{ ...readKey("writer"), throughId }] } };
  });
  const read = async () => JSON.parse((await handler(request("1"))).body!).events.map(
    (row: Row) => [row.id, row.read]
  );
  assert.deepEqual(await read(), [[newer.id, false], [follow.id, true], [older.id, true]]);
  const marked = await handler({
    ...request(), routeKey: "PUT /me/activity/read", body: JSON.stringify({ throughId: newer.id })
  });
  assert.equal(marked.statusCode, 200);
  assert.deepEqual(await read(), [[newer.id, true], [follow.id, true], [older.id, true]]);
});
