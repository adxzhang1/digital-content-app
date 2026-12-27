import assert from "node:assert/strict";
import test from "node:test";
import { BatchGetCommand } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "./dynamodb.js";
import { batchRead } from "./batch-read.js";

test("batch reads deduplicate, respect the service limit and retry only unprocessed keys", async t => {
  const keys = Array.from({ length: 101 }, (_, i) => ({ PK: "p" + i, SK: "METADATA" }));
  const expected = [keys.slice(0, 100), [keys[0]], [keys[100]]];
  t.mock.method(documentClient, "send", async (command: unknown) => {
    assert.ok(command instanceof BatchGetCommand);
    const request = command.input.RequestItems!.table;
    const requested = request.Keys!;
    assert.equal(request.ConsistentRead, true);
    assert.deepEqual(requested, expected.shift());
    if (expected.length === 2) return {
      Responses: { table: requested.slice(1) },
      UnprocessedKeys: { table: { Keys: [requested[0]] } }
    };
    return { Responses: { table: requested } };
  });
  assert.deepEqual(await batchRead("table", []), []);
  const rows = await batchRead("table", [...keys, keys[2]]);
  assert.equal(expected.length, 0);
  assert.equal(rows.length, 101);
  assert.equal(new Set(rows.map(row => row.PK)).size, 101);
});

test("a throttled batch cannot be mistaken for absent records", async t => {
  const keys = [{ PK: "user", SK: "SUBSCRIPTION#creator" }];
  const send = t.mock.method(documentClient, "send", async () => ({
    UnprocessedKeys: { table: { Keys: keys } }
  }));
  await assert.rejects(batchRead("table", keys), /Incomplete DynamoDB batch read/);
  assert.equal(send.mock.callCount(), 4);
});
