import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { TransactGetCommand } from "@aws-sdk/lib-dynamodb";
import { v7 as uuid } from "uuid";
import { conflictMarker } from "../lib/moderation-queue.js";
import { options, verifyRecipient } from "./appeal-recipient.js";

const env = {
  AWS_ACCOUNT_ID: "123456789012", AWS_REGION: "us-west-2",
  USERS_TABLE_NAME: "DigitalContentApp-dev-UsersTableA-Example",
  POSTS_TABLE_NAME: "DigitalContentApp-dev-PostsTableB-Example"
};
const target = "dev 123456789012 us-west-2";
const arn = "arn:aws:dynamodb:us-west-2:123456789012:table/";
const account = { userId: "u_" + uuid(), profileId: "p_" + uuid() };
const { userId, profileId } = account;
const caseId = uuid();
const hidden = { caseId, profileId, action: "hide-post", target: "post" };
const removed = {
  caseId, profileId: "p_" + uuid(), action: "remove-comment", target: "comment",
  commentId: uuid(), commentConflict: conflictMarker(caseId, profileId)
};
type Row = Record<string, unknown> | undefined;

// The verifier accepts a single injected reader. No SDK client is used.
async function run(decision: Row, owner: Row, answers = [target, userId, caseId]) {
  const calls: TransactGetCommand[] = [];
  const output: string[] = [];
  await verifyRecipient(async command => {
    assert.ok(command instanceof TransactGetCommand);
    calls.push(command);
    return { Responses: [{ Item: owner }, { Item: decision }] };
  }, options([], env, true), {
    print: line => { output.push(line); },
    ask: async prompt => { output.push(prompt); return answers.shift() ?? ""; }
  });
  return { calls, output };
}

test("verification requires a private terminal, no arguments and a single confirmed stage", async () => {
  assert.throws(() => options([], env, false));
  for (const args of [[userId], [caseId], ["verify"], ["--json"]]) {
    assert.throws(() => options(args, env, true));
  }
  for (const update of [
    { AWS_ACCOUNT_ID: "123" }, { AWS_REGION: undefined }, { AWS_REGION: "other" },
    { USERS_TABLE_NAME: "UsersTable" }, { POSTS_TABLE_NAME: "DigitalContentApp-prod-PostsTableA" },
    { POSTS_TABLE_NAME: env.USERS_TABLE_NAME }, { POSTS_TABLE_NAME: env.POSTS_TABLE_NAME + "\n" }
  ]) assert.throws(() => options([], { ...env, ...update }, true));
  for (const inputs of [
    ["prod 123456789012 us-west-2", userId, caseId], ["dev 000000000000 us-west-2", userId, caseId],
    ["dev 123456789012 us-east-1", userId, caseId], [target, ""], [target, userId, ""],
    [target, profileId, caseId], [target, userId, randomUUID()], [target, userId, caseId + "\n"]
  ]) assert.equal((await run(hidden, account, inputs)).calls.length, 0);
});

test("one read transaction pins both ARNs, exact keys and narrow projections", async () => {
  const { calls } = await run(hidden, account);
  assert.equal(calls.length, 1);
  const items = calls[0].input.TransactItems!;
  assert.equal(items.length, 2);
  assert.deepEqual(items[0].Get, {
    TableName: arn + env.USERS_TABLE_NAME, Key: { PK: "USER#" + userId, SK: "METADATA" },
    ProjectionExpression: "userId, profileId"
  });
  const audit = items[1].Get!;
  assert.equal(audit.TableName, arn + env.POSTS_TABLE_NAME);
  assert.deepEqual(audit.Key, { PK: "MODERATION#CLOSED", SK: "REVIEW#" + caseId });
  const columns = audit.ProjectionExpression!.split(", ").map(name => audit.ExpressionAttributeNames?.[name] ?? name);
  assert.deepEqual(columns, [
    "caseId", "profileId", "action", "target", "legacy", "commentId", "commentConflict",
    "sourceCaseId", "restoredByCaseId"
  ]);
});

test("creator actions and matching replies return the same status without revealing stored data", async () => {
  for (const decision of [
    hidden, { ...hidden, restoredByCaseId: uuid() },
    { ...hidden, action: "clear-preview", target: "preview" },
    { ...hidden, action: "restore-post", sourceCaseId: uuid() }, removed, { ...removed, profileId }
  ]) {
    const { output } = await run(
      { ...decision, reviewerId: "sensitive", caption: "sensitive" },
      { ...account, firebaseUid: "sensitive", moderatorKey: "sensitive" }
    );
    assert.equal(output.at(-1), "Recipient verified.");
    for (const value of [userId, profileId, caseId, removed.commentConflict, removed.profileId, "sensitive"]) {
      assert.ok(!output.join(" ").includes(value));
    }
  }
});

test("unrelated, ambiguous, legacy and missing records give an identical private denial", async () => {
  const denied = (await run(undefined, account)).output;
  assert.equal(denied.at(-1), "Recipient not verified.");
  for (const owner of [undefined, { ...account, userId: "u_" + uuid() },
    { ...account, profileId: "malformed" }, { ...account, profileId: "p_" + uuid() }]) {
    assert.deepEqual((await run(hidden, owner)).output, denied);
  }
  for (const record of [
    { ...hidden, legacy: true }, { ...hidden, action: "resolve" }, { ...hidden, caseId: uuid() },
    { ...hidden, target: "preview" }, { ...hidden, action: "restore-post" },
    { ...hidden, action: "restore-post", sourceCaseId: caseId },
    { ...hidden, commentConflict: removed.commentConflict }, { ...hidden, commentId: uuid() },
    { ...removed, target: "post" }, { ...removed, commentId: undefined },
    { ...removed, profileId, commentConflict: undefined },
    { ...removed, profileId, commentConflict: conflictMarker(uuid(), profileId) },
    { ...removed, profileId, commentConflict: conflictMarker(caseId, removed.profileId) }
  ]) assert.deepEqual((await run(record, account)).output, denied);
  // The post owner cannot claim the deleted reply of another account.
  assert.deepEqual((await run(removed, { ...account, profileId: removed.profileId })).output, denied);
});
