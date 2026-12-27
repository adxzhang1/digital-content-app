import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { v7 as uuidv7 } from "uuid";
import { documentClient } from "../lib/dynamodb.js";
import { administer, options } from "./moderator-grants.js";

const env = {
  AWS_ACCOUNT_ID: "123456789012", AWS_REGION: "us-west-2",
  USERS_TABLE_NAME: "DigitalContentApp-dev-UsersTableA-Example",
  PROFILES_TABLE_NAME: "DigitalContentApp-dev-ProfilesTableB-Example"
};
const target = "dev 123456789012 us-west-2";
const prefix = "arn:aws:dynamodb:us-west-2:123456789012:table/";
const uid = "knownUid";
const grant = "GRANT knownUid @verified";
const owner = { userId: "u_" + uuidv7(), profileId: "p_" + uuidv7() };
const revoke = "REVOKE " + uid + " " + owner.userId;
const key = "c3".repeat(32);
type Row = Record<string, unknown>;

function fixture(t: TestContext) {
  const rows: Record<string, Row | undefined> = {
    ["FIREBASE_UID#" + uid]: owner,
    ["USER#" + owner.userId]: { ...owner, firebaseUid: uid },
    ["PROFILE#" + owner.profileId]: { ...owner, username: "verified" }
  };
  const output: string[] = [];
  const reads: string[] = [];
  const changes: TransactWriteCommand[] = [];
  t.mock.method(documentClient, "send", async (cmd: GetCommand | TransactWriteCommand) => {
    if (cmd instanceof GetCommand) {
      const { Key, TableName, ConsistentRead } = cmd.input;
      assert.equal(ConsistentRead, true);
      assert.equal(Key?.SK, "METADATA");
      const id = Key!.PK;
      assert.equal(TableName, prefix + (id.startsWith("PROFILE#") ? env.PROFILES_TABLE_NAME : env.USERS_TABLE_NAME));
      reads.push(id);
      return { Item: rows[id] };
    }
    assert.ok(cmd instanceof TransactWriteCommand);
    changes.push(cmd);
    return {};
  });
  const run = (action: string, ...answers: string[]) =>
    administer(documentClient, options([action], env, true), {
      print: line => { output.push(line); },
      ask: async prompt => { output.push(prompt); return answers.shift() ?? ""; }
    });
  return { run, rows, reads, output, changes };
}

test("access CLI rejects noninteractive usage, inline IDs and mixed or ambiguous destinations", () => {
  assert.throws(() => options(["grant"], env, false));
  for (const args of [[], ["list"], ["grant", uid], ["status", "--json"]]) {
    assert.throws(() => options(args, env, true));
  }
  for (const update of [
    { AWS_ACCOUNT_ID: undefined }, { AWS_ACCOUNT_ID: "123" }, { AWS_REGION: "other" },
    { USERS_TABLE_NAME: "UsersTable" }, { PROFILES_TABLE_NAME: "DigitalContentApp-prod-ProfilesTableA" },
    { PROFILES_TABLE_NAME: "DigitalContentApp-dev-UsersTableB" }
  ]) assert.throws(() => options(["grant"], { ...env, ...update }, true));
});

test("no reads before confirming the exact target and supplying a single Firebase UID", async t => {
  const db = fixture(t);
  await db.run("grant", "prod 123456789012 us-west-2", uid, grant);
  await db.run("status", "dev 111111111111 us-west-2", uid);
  await db.run("grant", target, "");
  await assert.rejects(db.run("grant", target, "knownUid\n", grant));
  assert.equal(db.reads.length, 0);
  assert.equal(db.changes.length, 0);
});

test("grant requires matching account, active owner, validated handle and typed confirmation", async t => {
  const db = fixture(t);
  await assert.rejects(db.run("grant", target, "missing", grant));
  const profile = "PROFILE#" + owner.profileId;
  for (const change of [
    { status: "SUSPENDED" }, { deletedAt: "yesterday" }, { userId: "other" }, { username: "injected\n" }
  ]) {
    db.rows[profile] = { ...owner, username: "verified", ...change };
    await assert.rejects(db.run("grant", target, uid, grant));
  }
  db.rows[profile] = { ...owner, username: "verified" };
  await db.run("grant", target, uid, "GRANT other @verified");
  await db.run("grant", target, uid, "GRANT knownUid @other");
  db.rows["USER#" + owner.userId] = { ...owner, firebaseUid: "reassigned" };
  await assert.rejects(db.run("grant", target, uid, grant));
  assert.equal(db.changes.length, 0);
  assert.doesNotMatch(db.output.join(" "), /injected/);
});

test("grants bind both identities and active ownership, change only the missing grant and never print it", async t => {
  const db = fixture(t);
  await db.run("grant", target, uid, grant);
  const items = db.changes[0].input.TransactItems!;
  assert.equal(items.length, 3);
  const reverse = items[0].ConditionCheck!;
  const profile = items[1].ConditionCheck!;
  const change = items[2].Update!;
  assert.equal(reverse.TableName, prefix + env.USERS_TABLE_NAME);
  assert.equal(reverse.Key!.PK, "USER#" + owner.userId);
  assert.equal(reverse.ExpressionAttributeValues![":uid"], uid);
  assert.match(reverse.ConditionExpression!, /userId = :user AND profileId = :profile AND firebaseUid = :uid/);
  assert.equal(profile.TableName, prefix + env.PROFILES_TABLE_NAME);
  assert.equal(profile.Key!.PK, "PROFILE#" + owner.profileId);
  assert.match(profile.ConditionExpression!, /attribute_not_exists\(deletedAt\)/);
  assert.equal(profile.ExpressionAttributeValues![":name"], "verified");
  assert.equal(profile.ExpressionAttributeValues![":ownerUser"], owner.userId);
  assert.equal(change.TableName, prefix + env.USERS_TABLE_NAME);
  assert.deepEqual(change.Key, { PK: "FIREBASE_UID#" + uid, SK: "METADATA" });
  assert.match(change.ConditionExpression!, /userId = :user AND profileId = :profile AND attribute_not_exists\(moderatorKey\)/);
  assert.equal(change.UpdateExpression, "SET moderatorKey = :new");
  const generated = change.ExpressionAttributeValues![":new"];
  assert.equal(/^[0-9a-f]{64}$/.test(generated), true);
  assert.equal(db.output.join(" ").includes(generated), false);
});

test("status and repeated grants preserve an existing grant, revocation pins it even when the profile is gone", async t => {
  const db = fixture(t);
  await db.run("revoke", target, uid, revoke);
  db.rows["FIREBASE_UID#" + uid] = { ...owner, moderatorKey: key };
  db.rows["PROFILE#" + owner.profileId] = undefined;
  await db.run("status", target, uid);
  await db.run("grant", target, uid, grant);
  await db.run("revoke", target, uid, "REVOKE other " + owner.userId);
  assert.equal(db.changes.length, 0);
  await db.run("revoke", target, uid, revoke);
  assert.ok(db.reads.every(id => id === "FIREBASE_UID#" + uid));
  assert.equal(db.changes.length, 1);
  const items = db.changes[0].input.TransactItems!;
  assert.equal(items.length, 1);
  const change = items[0].Update!;
  assert.equal(change.TableName, prefix + env.USERS_TABLE_NAME);
  assert.equal(change.Key!.PK, "FIREBASE_UID#" + uid);
  assert.equal(change.UpdateExpression, "REMOVE moderatorKey");
  assert.match(change.ConditionExpression!, /userId = :user AND profileId = :profile AND moderatorKey = :previous/);
  assert.equal(change.ExpressionAttributeValues![":previous"] === key, true);
  assert.equal(db.output.join(" ").includes(key), false);
});
