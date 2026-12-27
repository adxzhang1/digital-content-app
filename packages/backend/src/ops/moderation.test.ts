import test from "node:test";
import assert from "node:assert/strict";
import {
  type DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand
} from "@aws-sdk/lib-dynamodb";
import { review, settings } from "./moderation.js";

const env = { POSTS_TABLE_NAME: "Orbit-Posts", AWS_REGION: "us-west-2" };
const report = {
  PK: "MODERATION#OPEN",
  SK: "POST#post_1#USER#privateReporter",
  reporterId: "privateReporter",
  postId: "post_1",
  profileId: "p_owner",
  createdAt: "2026-11-01T12:35:35.000Z",
  reason: "spam"
};
const published = {
  postId: report.postId, profileId: report.profileId,
  createdAt: "2026-10-01T12:35:35.000Z", status: "READY", version: 3,
  visibility: "MEMBERS", publicPreview: "Signed print\u202e edition",
  caption: "hello\n\x1b[31mworld\u202e",
  media: [{ processedKey: "private-media" }]
};
const comment = {
  commentId: "01980000-0000-7000-8000-000000000001",
  profileId: "replyAuthor",
  body: "Untrusted\x1b[0m\u202e reply",
  createdAt: "2026-10-21T00:00:00.000Z"
};

// The CLI is never called against AWS in these tests.
function fixture(options: {
  post?: Partial<typeof published> | null;
  comment?: Partial<typeof comment> | null;
  target?: "post" | "comment" | "preview";
  conflict?: boolean;
  more?: boolean;
} = {}) {
  const printed: string[] = [];
  const writes: TransactWriteCommand[] = [];
  const queries: QueryCommand[] = [];
  const selected = { ...report, ...(options.target && { target: options.target }) };
  const record = options.comment === undefined ? selected : {
    ...selected,
    commentId: comment.commentId,
    SK: "POST#post_1#COMMENT#" + comment.commentId + "#USER#privateReporter"
  };
  const db = {
    async send(command: unknown) {
      if (command instanceof QueryCommand) {
        queries.push(command);
        assert.equal(command.input.TableName, env.POSTS_TABLE_NAME);
        assert.equal(command.input.Limit, 20);
        assert.equal(command.input.ConsistentRead, true);
        assert.equal(command.input.ExpressionAttributeValues?.[":open"], report.PK);
        assert.match(command.input.ProjectionExpression!, /#target/);
        assert.equal(command.input.ExpressionAttributeNames?.["#target"], "target");
        return {
          Items: [record],
          LastEvaluatedKey: options.more && queries.length === 1
            ? { PK: report.PK, SK: report.SK } : undefined
        };
      }
      if (command instanceof GetCommand) {
        assert.equal(command.input.TableName, env.POSTS_TABLE_NAME);
        if (command.input.Key?.SK === "COMMENT#" + comment.commentId) {
          assert.equal(command.input.Key.PK, "POST#post_1");
          assert.equal(command.input.ConsistentRead, true);
          return { Item: options.comment && { ...comment, ...options.comment } };
        }
        assert.deepEqual(command.input.Key, { PK: "POST#post_1", SK: "METADATA" });
        assert.equal(command.input.ConsistentRead, true);
        assert.doesNotMatch(command.input.ProjectionExpression!, /media/i);
        if (options.comment !== undefined) {
          assert.doesNotMatch(command.input.ProjectionExpression!, /caption|publicPreview/);
        } else {
          assert.match(command.input.ProjectionExpression!, /publicPreview/);
          if (options.target === "preview") assert.doesNotMatch(command.input.ProjectionExpression!, /caption/);
        }
        return { Item: options.post === null ? undefined : { ...published, ...options.post } };
      }
      assert.ok(command instanceof TransactWriteCommand);
      writes.push(command);
      if (options.conflict) throw new Error("Stale decision");
      return {};
    }
  } as unknown as DynamoDBDocumentClient;
  const run = (args: string[], ...answers: string[]) => review(db, settings(args, env, true), {
    print: line => printed.push(line),
    ask: async () => {
      assert.ok(answers.length, "Unexpected prompt");
      return answers.shift()!;
    }
  });
  return { run, writes, queries, printed };
}

test("rejects non-terminal use, missing settings, cross-table overrides and unknown operations", () => {
  assert.throws(() => settings([], env, false));
  assert.throws(() => settings([], {}, true));
  assert.throws(() => settings(["list", "other"], env, true));
  assert.throws(() => settings(["drop"], env, true));
  assert.throws(() => settings([], { ...env, POSTS_TABLE_NAME: "arn:aws:dynamodb:other" }, true));
  assert.throws(() => settings([], { ...env, AWS_REGION: "untrusted/url" }, true));
});

test("the default inbox reads only requested pages and keeps reporter identities private", async () => {
  const { run, printed, queries, writes } = fixture({ more: true });
  await run([], "n");
  assert.equal(queries.length, 2);
  assert.deepEqual(queries[1].input.ExclusiveStartKey, { PK: report.PK, SK: report.SK });
  assert.equal(writes.length, 0);
  assert.match(printed.join(" "), /spam/);
  assert.doesNotMatch(printed.join(" "), /privateReporter|hello|private-media|Signed print/);
});

test("selection, case ID and confirmation are all required for a write", async () => {
  const { run, writes } = fixture();
  await run(["hide-post"], "");
  await run(["hide-post"], "1", "");
  await run(["hide-post"], "1", "case-33", "hide-post other");
  await assert.rejects(run(["resolve"], "99"));
  await assert.rejects(run(["resolve"], "1", "unsafe content"));
  assert.equal(writes.length, 0);
});

test("hide-post atomically checks both versions, archives a restricted decision and removes both indexes", async () => {
  const { run, writes, printed } = fixture();
  await run(["hide-post"], "1", "case-33", "hide-post post_1");
  assert.equal(writes.length, 1);
  const actions = writes[0].input.TransactItems!;
  assert.equal(actions.length, 3);
  const [{ Delete }, { Put }, { Update }] = actions;
  for (const item of [Delete, Put, Update]) assert.equal(item?.TableName, env.POSTS_TABLE_NAME);
  assert.deepEqual(Delete?.Key, { PK: report.PK, SK: report.SK });
  assert.match(Delete!.ConditionExpression!, /createdAt = :created/);
  assert.equal(Delete?.ExpressionAttributeValues?.[":created"], report.createdAt);
  assert.equal(Delete?.ExpressionAttributeValues?.[":reporter"], report.reporterId);
  assert.match(Delete!.ConditionExpression!, /attribute_not_exists\(#target\)/);
  assert.equal(Put?.Item?.PK, "MODERATION#CLOSED");
  assert.match(Put?.Item?.SK, /^CASE#case-33#/);
  assert.equal(Put?.Item?.decision, "hide-post");
  assert.doesNotMatch(JSON.stringify(Put?.Item), /privateReporter|hello|private-media|Signed print/);
  assert.deepEqual(Update?.Key, { PK: "POST#post_1", SK: "METADATA" });
  assert.equal(Update?.ExpressionAttributeValues?.[":hidden"], "HIDDEN");
  assert.equal(Update?.ExpressionAttributeValues?.[":version"], 3);
  assert.equal(Update?.ExpressionAttributeValues?.[":status"], "READY");
  assert.match(Update!.ConditionExpression!, /#status = :status AND #version = :version/);
  assert.match(Update!.ConditionExpression!, /publicPreview = :preview/);
  assert.equal(Update?.ExpressionAttributeValues?.[":preview"], published.publicPreview);
  assert.equal(Update?.ExpressionAttributeValues?.[":caption"], published.caption);
  assert.equal(Update?.ExpressionAttributeValues?.[":visibility"], published.visibility);
  assert.match(Update!.UpdateExpression!, /REMOVE GSI1PK, GSI1SK, GSI2PK, GSI2SK/);
  assert.doesNotMatch(printed.join(" "), /privateReporter|private-media|\n|\x1b|\u202e/);
  assert.match(printed.join(" "), /Public preview "Signed print +edition"/);
  assert.match(printed.join(" "), /Caption "hello/);
});

test("preview reports cannot trigger a hide or comment removal and reveal only the public line", async () => {
  const { run, writes, printed } = fixture({ target: "preview" });
  await run(["hide-post"], "1");
  await run(["remove-comment"], "1");
  assert.equal(writes.length, 0);
  assert.doesNotMatch(printed.join(" "), /Signed print|hello/);
  await run(["resolve"], "1", "case-22", "resolve post_1");
  assert.equal(writes.length, 1);
  assert.match(printed.join(" "), /Public preview "Signed print +edition"/);
  assert.doesNotMatch(printed.join(" "), /Caption|hello|private-media|privateReporter/);
  const actions = writes[0].input.TransactItems!;
  assert.equal(actions[0].Delete?.ExpressionAttributeValues?.[":target"], "preview");
  assert.equal(actions[1].Put?.Item?.target, "preview");
  assert.equal(actions[2].ConditionCheck?.ExpressionAttributeValues?.[":preview"], published.publicPreview);
  assert.doesNotMatch(JSON.stringify(actions), /hello|private-media|caption/);
});

test("resolve guards the public line even on a captionless or legacy post", async () => {
  for (const publicPreview of [undefined, published.publicPreview]) {
    const { run, writes, printed } = fixture({ post: { caption: "", version: undefined, publicPreview } });
    await run(["resolve"], "1", "case-8", "resolve post_1");
    const guard = writes[0].input.TransactItems![2].ConditionCheck!;
    assert.match(guard.ConditionExpression!, /attribute_not_exists\(#version\)/);
    if (publicPreview) {
      assert.match(printed.join(" "), /Public preview/);
      assert.equal(guard.ExpressionAttributeValues?.[":preview"], publicPreview);
    } else {
      assert.doesNotMatch(printed.join(" "), /Public preview/);
      assert.match(guard.ConditionExpression!, /attribute_not_exists\(publicPreview\)/);
    }
  }
});

test("refuses to hide missing, removed, or differently owned posts", async () => {
  for (const post of [null, { status: "DELETED" }, { status: "HIDDEN" }]) {
    const { run, writes } = fixture({ post });
    await run(["hide-post"], "1");
    assert.equal(writes.length, 0);
  }
  const { run, writes } = fixture({ post: { profileId: "someone_else" } });
  await assert.rejects(run(["hide-post"], "1"));
  assert.equal(writes.length, 0);
});

test("resolving still guards the post snapshot, including absent records and legacy versions", async () => {
  for (const post of [null, { version: undefined }, { status: "HIDDEN" }]) {
    const { run, writes } = fixture({ post });
    await run(["resolve"], "1", "case-43", "resolve post_1");
    const actions = writes[0].input.TransactItems!;
    assert.equal(actions[1].Put?.Item?.decision, "resolve");
    const guard = actions[2].ConditionCheck;
    assert.ok(guard);
    assert.ok(!actions.some(action => action.Update));
    if (!post) assert.equal(guard.ConditionExpression, "attribute_not_exists(PK)");
    else if ("version" in post) assert.match(guard.ConditionExpression!, /attribute_not_exists\(#version\)/);
    else assert.equal(guard.ExpressionAttributeValues?.[":status"], "HIDDEN");
  }
});

test("a stale report or post aborts the transaction without a false success or automatic re-review", async () => {
  const { run, writes, printed } = fixture({ conflict: true });
  await assert.rejects(run(["resolve"], "1", "case-43", "resolve post_1"), /Stale decision/);
  assert.equal(writes.length, 1);
  assert.doesNotMatch(printed.join(" "), /Decision recorded/);
});

test("removing one comment checks the reviewed text, decrements once and withdraws its notification", async () => {
  const { run, printed, writes } = fixture({ comment });
  await run([]);
  assert.doesNotMatch(printed.join(" "), /Untrusted|privateReporter/);
  await run(["remove-comment"], "1", "case-47", "remove-comment " + comment.commentId);
  assert.match(printed.join(" "), /Untrusted/);
  assert.doesNotMatch(printed.join(" "), /privateReporter|replyAuthor|hello|Signed print|\x1b|\u202e/);
  assert.equal(writes.length, 1);
  const actions = writes[0].input.TransactItems!;
  assert.equal(actions.length, 5);
  const [close, archive, count, target, notification] = actions;
  assert.equal(close.Delete?.ExpressionAttributeValues?.[":comment"], comment.commentId);
  assert.equal(archive.Put?.Item?.commentId, comment.commentId);
  assert.equal(archive.Put?.Item?.decision, "remove-comment");
  assert.doesNotMatch(JSON.stringify(archive), /Untrusted|replyAuthor|privateReporter/);
  assert.equal(count.Update?.UpdateExpression, "ADD commentCount :delta");
  assert.match(count.Update!.ConditionExpression!, /#version = :version AND commentCount >= :one/);
  assert.equal(count.Update?.ExpressionAttributeValues?.[":delta"], -1);
  assert.equal(count.Update?.ExpressionAttributeValues?.[":status"], "READY");
  assert.equal(target.Delete?.Key?.SK, "COMMENT#" + comment.commentId);
  assert.equal(target.Delete?.ExpressionAttributeValues?.[":text"], comment.body);
  assert.equal(target.Delete?.ExpressionAttributeValues?.[":author"], comment.profileId);
  assert.deepEqual(notification.Delete?.Key, { PK: "PROFILE#p_owner", SK: "ACTIVITY#" + comment.commentId });
  assert.match(notification.Delete!.ConditionExpression!, /attribute_not_exists\(PK\) OR/);
  assert.equal(notification.Delete?.ExpressionAttributeValues?.[":post"], report.postId);
  assert.ok(actions.every(item => (item.Delete ?? item.Put ?? item.Update)?.TableName === env.POSTS_TABLE_NAME));
});

test("wrong target types, stale comments, inactive posts and incorrect confirmations never remove content", async () => {
  const wrong = fixture();
  await wrong.run(["remove-comment"], "1");
  assert.equal(wrong.writes.length, 0);
  const reply = fixture({ comment });
  await reply.run(["hide-post"], "1");
  await reply.run(["remove-comment"], "1", "case", "remove-comment post_1");
  assert.equal(reply.writes.length, 0);
  const hidden = fixture({ comment, post: { status: "HIDDEN" } });
  await hidden.run(["remove-comment"], "1");
  assert.equal(hidden.writes.length, 0);
  const missing = fixture({ comment: null });
  await missing.run(["remove-comment"], "1");
  assert.equal(missing.writes.length, 0);
  await missing.run(["resolve"], "1", "case", "resolve " + comment.commentId);
  const actions = missing.writes[0].input.TransactItems!;
  assert.equal(actions.length, 4);
  assert.equal(actions[3].ConditionCheck?.ConditionExpression, "attribute_not_exists(PK)");
  assert.ok(!actions.some(item => item.Update));
  const self = fixture({ comment: { profileId: report.profileId } });
  await self.run(["remove-comment"], "1", "case", "remove-comment " + comment.commentId);
  assert.equal(self.writes[0].input.TransactItems!.length, 4);
});
