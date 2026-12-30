import assert from "node:assert/strict";
import test from "node:test";
import { BatchGetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "../lib/dynamodb.js";
import { indexCreators } from "./index-creators.js";

test("legacy directory indexing requires an explicit, bounded list of handles", async t => {
  const send = t.mock.method(documentClient, "send", () => assert.fail("Unexpected read"));
  for (const args of [[], ["--apply"], ["*"], ["aria", "ARLO"], Array.from({ length: 51 }, (_, i) => "user" + i)]) {
    await assert.rejects(indexCreators("profiles", args), /exact lowercase usernames/);
  }
  assert.equal(send.mock.callCount(), 0);
});

test("legacy indexing is read-only by default and atomically adds only missing valid pointers", async t => {
  const names = ["aria", "arlo", "mira", "mina", "remy"];
  const rows = [
    ...names.map(username => ({ PK: "USERNAME#" + username, SK: "METADATA", profileId: username })),
    ...names.map(username => ({
      PK: "PROFILE#" + username, SK: "METADATA", profileId: username,
      username: username === "mina" ? "renamed" : username,
      ...(username === "remy" && { deletedAt: "yesterday" })
    })),
    { PK: "SEARCH#ar", SK: "USERNAME#arlo", profileId: "arlo" },
    { PK: "SEARCH#mi", SK: "USERNAME#mira", profileId: "other" }
  ];
  const writes: TransactWriteCommand[] = [];
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof TransactWriteCommand) {
      writes.push(command);
      return {};
    }
    assert.ok(command instanceof BatchGetCommand);
    const keys = command.input.RequestItems!.profiles.Keys!;
    return { Responses: {
      profiles: rows.filter(row => keys.some(key => key.PK === row.PK && key.SK === row.SK))
    } };
  });
  const dryRun = await indexCreators("profiles", [...names, "aria"]);
  assert.deepEqual(dryRun.map(result => result.status), [
    "would index", "already indexed", "conflict", "missing or stale", "missing or stale"
  ]);
  assert.equal(writes.length, 0);
  await indexCreators("profiles", ["--apply", ...names]);
  assert.equal(writes.length, 1);
  const [alias, profile, pointer] = writes[0].input.TransactItems!;
  assert.equal(alias.ConditionCheck?.Key?.PK, "USERNAME#aria");
  assert.equal(profile.ConditionCheck?.Key?.PK, "PROFILE#aria");
  assert.equal(pointer.Put?.ConditionExpression, "attribute_not_exists(PK)");
  assert.deepEqual(pointer.Put?.Item, { PK: "SEARCH#ar", SK: "USERNAME#aria", profileId: "aria" });
});
