import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "../lib/dynamodb.js";
import { queueKey, submitCase, supportKey, timestamp } from "../lib/support.js";
import { options, reviewSupport } from "./support-inbox.js";

const env = { AWS_REGION: "us-west-2", SUPPORT_TABLE_NAME: "DigitalContentApp-dev-SupportTableABC-Example" };

function fixture(t: TestContext, stale = false) {
  const data = submitCase(undefined, {
    category: "CLOSURE", message: "My question\nSecond line\u2028spoof\u2029prompt", requestId: randomUUID()
  }, timestamp());
  assert.ok(typeof data !== "string");
  const key = supportKey("u_private", data.category);
  const index = { ...key, ...queueKey(data) };
  const writes: PutCommand[] = [];
  let reads = 0;
  t.mock.method(documentClient, "send", async (cmd: QueryCommand | GetCommand | PutCommand) => {
    if (cmd instanceof QueryCommand) {
      assert.equal(cmd.input.Limit, 20);
      assert.equal(cmd.input.IndexName, "OpenRequests");
      return { Items: [index] };
    }
    if (cmd instanceof GetCommand) {
      reads++;
      assert.equal(cmd.input.ConsistentRead, true);
      assert.deepEqual(cmd.input.Key, key);
      return { Item: { ...index, ...data, id: stale ? randomUUID() : data.id } };
    }
    assert.ok(cmd instanceof PutCommand);
    writes.push(cmd);
    return {};
  });
  const printed: string[] = [];
  const run = (action: string, ...answers: string[]) => reviewSupport(documentClient, options([action], env, true), {
    ask: async () => answers.shift() ?? "",
    print: line => { printed.push(line); }
  });
  return { run, data, writes, printed, reads: () => reads };
}

test("support CLI fails closed for redirected input, arbitrary tables and message arguments", () => {
  assert.throws(() => options([], env, false));
  assert.throws(() => options(["reply", "text"], env, true));
  assert.throws(() => options(["purge"], env, true));
  assert.throws(() => options([], { ...env, SUPPORT_TABLE_NAME: "PostsTable" }, true));
  assert.equal(options([], env, true).operation, "list");
});

test("operator listings do not retrieve account messages", async t => {
  const db = fixture(t);
  await db.run("list");
  assert.doesNotMatch(db.printed.join(" "), /u_private|question|Second/);
  assert.match(db.printed.join(" "), /CLOSURE/);
  assert.equal(db.reads(), 0);
  assert.equal(db.writes.length, 0);
});

test("a stale index entry never displays the replacement conversation", async t => {
  const db = fixture(t, true);
  await db.run("reply", "1", "Answer", "REPLY " + db.data.id);
  assert.match(db.printed.join(" "), /expired or changed/);
  assert.doesNotMatch(db.printed.join(" "), /question/);
  assert.equal(db.writes.length, 0);
});

test("review requires explicit confirmation and conditionally removes the sparse index key", async t => {
  const db = fixture(t);
  await db.run("view", "1");
  await db.run("reply", "1", "Response", "CLOSE " + db.data.id);
  assert.equal(db.writes.length, 0);
  assert.ok(db.printed.every(line => !/[\n\r\u2028\u2029]/.test(line)));
  assert.ok(db.printed.some(line => line.includes("line\\u2028spoof\\u2029prompt")));
  for (const [command, expected] of [["reply", "REPLIED"], ["close", "CLOSED"]]) {
    await db.run(command, "1", "Response", command.toUpperCase() + " " + db.data.id);
    const input = db.writes.at(-1)!.input;
    assert.equal(input.Item?.status, expected);
    assert.equal(input.Item?.queue, undefined);
    assert.equal(input.Item?.position, undefined);
    assert.equal(input.Item?.messages.at(-1).author, "SUPPORT");
    assert.equal(input.ExpressionAttributeValues?.[":old"], db.data.revision);
  }
  assert.equal(db.writes.length, 2);
});
