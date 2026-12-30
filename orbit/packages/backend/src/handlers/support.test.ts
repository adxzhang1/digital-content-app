import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { documentClient } from "../lib/dynamodb.js";
import { readCase, replyToCase, supportKey, timestamp, writeCase } from "../lib/support.js";
import { handler } from "./support.js";

const table = "support";
process.env.SUPPORT_TABLE_NAME = table;
const key = supportKey("viewer", "CLOSURE");

function request(method: string, body?: unknown, userId = "viewer", revision?: string) {
  return {
    requestContext: {
      http: { method },
      authorizer: { lambda: { firebaseUid: "uid", userId, profileId: "p_self" } }
    },
    pathParameters: { category: "CLOSURE" },
    queryStringParameters: revision && { revision },
    body: JSON.stringify(body)
  } as unknown as APIGatewayProxyEventV2;
}

function ticket(message = "Please explain how to close my account.") {
  return { category: "CLOSURE", message, requestId: randomUUID() };
}

function database(t: TestContext) {
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  const rows = new Map<string, Record<string, unknown>>();
  const writes: PutCommand[] = [];
  t.mock.method(documentClient, "send", async (command: QueryCommand | PutCommand | GetCommand) => {
    assert.equal(command.input.TableName, table);
    if (command instanceof QueryCommand) {
      assert.equal(command.input.ConsistentRead, true);
      assert.equal(command.input.Limit, 5);
      assert.equal(command.input.IndexName, undefined);
      const pk = command.input.ExpressionAttributeValues?.[":pk"];
      return { Items: [...rows.values()].filter(item => item.PK === pk) };
    }
    if (command instanceof GetCommand) {
      assert.equal(command.input.ConsistentRead, true);
      return { Item: rows.get(command.input.Key!.PK + command.input.Key!.SK) };
    }
    assert.ok(command instanceof PutCommand);
    const row = command.input.Item!;
    const id = row.PK + row.SK;
    const current = rows.get(id);
    const values = command.input.ExpressionAttributeValues!;
    const conflict = values[":old"]
      ? values[":old"] !== current?.revision || Number(current?.expiresAt) <= values[":now"]
      : current && Number(current.expiresAt) > values[":now"];
    if (conflict) throw new ConditionalCheckFailedException({ message: "changed", $metadata: {} });
    writes.push(command);
    rows.set(id, row);
    return {};
  });
  return {
    writes, advance: (seconds: number) => { clock += seconds * 1000; },
    current: () => readCase(documentClient, table, key, timestamp().seconds),
    row: () => rows.get(key.PK + key.SK)!
  };
}

test("support rejects missing identities, forged fields and invalid requests before reading", async t => {
  const api = t.mock.method(documentClient, "send", () => { throw new Error("No DB access expected"); });
  const guest = request("GET");
  Reflect.deleteProperty(guest.requestContext, "authorizer");
  assert.equal((await handler(guest)).statusCode, 401);
  assert.equal((await handler(request("POST", ticket(), ""))).statusCode, 403);
  for (const body of [
    ticket("  "), ticket("x".repeat(1201)), ticket("control\x1b[2J"), ticket("x\u202etext"),
    { ...ticket(), userId: "other" }, { ...ticket(), category: "ADMIN" },
    { ...ticket(), status: "CLOSED" }, { ...ticket(), requestId: "bad" },
    { ...ticket(), revision: "override" }
  ]) assert.equal((await handler(request("POST", body))).statusCode, 400);
  assert.equal((await handler(request("DELETE"))).statusCode, 400);
  assert.equal((await handler({ ...request("POST"), body: "{" })).statusCode, 400);
  assert.equal(api.mock.callCount(), 0);
});

test("a closure request is private, leaves the account alone and safely replays a lost response", async t => {
  const db = database(t);
  const payload = ticket();
  const sent = await handler(request("POST", payload));
  assert.equal(sent.statusCode, 200);
  assert.equal(sent.headers?.["cache-control"], "private, no-store");
  assert.doesNotMatch(sent.body!, /USER#|requestId|nextMessageAt|queue|position/);
  const { case: received } = JSON.parse(sent.body!);
  assert.equal(received.status, "OPEN");
  assert.equal(received.expiresAt, timestamp().seconds + 90 * 86400);
  assert.equal(db.row().queue, "OPEN");
  assert.equal(db.row().position, received.createdAt + "#" + received.id);
  assert.deepEqual(JSON.parse((await handler(request("GET", undefined, "other"))).body!), { cases: [] });
  assert.deepEqual(JSON.parse((await handler(request("GET"))).body!), { cases: [received] });
  assert.equal((await handler(request("POST", payload))).body, sent.body);
  assert.equal((await handler(request("POST", { ...payload, message: "Different" }))).statusCode, 409);
  assert.equal((await handler(request("POST", ticket()))).statusCode, 409);
  assert.equal((await handler(request("DELETE", undefined, "other", received.revision))).statusCode, 409);
  assert.equal(db.writes.length, 1);
  assert.equal(db.writes[0].input.ConditionExpression, "attribute_not_exists(PK) OR expiresAt <= :now");
});

test("replies and user follow-ups are revision checked and cannot overwrite withdrawals", async t => {
  const db = database(t);
  await handler(request("POST", ticket()));
  const first = (await db.current())!;
  const replied = replyToCase(first, "Is this about a subscription?", false, timestamp());
  await writeCase(documentClient, table, key, first, replied, timestamp().seconds);
  assert.equal(db.row().queue, undefined);
  assert.equal(db.writes[1].input.ConditionExpression, "revision = :old AND expiresAt > :now");
  assert.equal((await handler(request("DELETE", undefined, "viewer", first.revision))).statusCode, 409);
  const followUp = { ...ticket("No, it is my profile."), revision: replied.revision };
  assert.equal((await handler(request("POST", followUp))).statusCode, 429);
  db.advance(60);
  const sent = await handler(request("POST", followUp));
  assert.equal(sent.statusCode, 200);
  assert.equal((await handler(request("POST", followUp))).body, sent.body);
  const next = (await db.current())!;
  assert.equal(next.messages.length, 3);
  assert.equal(next.id, first.id);
  assert.equal(next.status, "OPEN");
  assert.equal(db.row().queue, "OPEN");
  const withdraw = request("DELETE", undefined, "viewer", next.revision);
  const result = await handler(withdraw);
  const withdrawn = JSON.parse(result.body!).case;
  assert.equal(withdrawn.status, "WITHDRAWN");
  assert.equal(result.body, (await handler(withdraw)).body);
  assert.equal(db.row().queue, undefined);
  assert.deepEqual(db.row().messages, []);
  assert.doesNotMatch(result.body!, /withdrawnFrom|subscription|profile/);
  const late = replyToCase(next, "A late reply", true, timestamp());
  await assert.rejects(writeCase(documentClient, table, key, next, late, timestamp().seconds), ConditionalCheckFailedException);
  assert.equal((await handler(request("POST", followUp))).statusCode, 409);
  assert.equal((await handler(request("POST", { ...ticket(), revision: withdrawn.revision }))).statusCode, 429);
});

for (const category of ["APPEAL", "SAFETY"] as const) {
  test(`additional ${category} incidents preserve queue order, identity, cooldown and reply space`, async t => {
    const db = database(t);
    const target = supportKey("viewer", category);
    const current = async () => (await readCase(documentClient, table, target, timestamp().seconds))!;
    const first = { ...ticket("First incident"), category };
    const sent = await handler(request("POST", first));
    assert.equal(JSON.parse(sent.body!).case.canAddDetails, true);
    const original = await current();
    const position = db.writes[0].input.Item!.position;
    const update = { ...ticket("New incident"), category, revision: original.revision };
    assert.equal((await handler(request("POST", update))).statusCode, 429);
    db.advance(60);
    const accepted = await handler(request("POST", update));
    assert.equal(accepted.statusCode, 200);
    assert.equal((await handler(request("POST", update))).body, accepted.body);
    assert.equal((await handler(request("POST", { ...update, requestId: randomUUID() }))).statusCode, 409);
    assert.equal(db.writes.length, 2);
    assert.equal(db.writes[1].input.Item!.position, position);
    const after = await current();
    assert.equal(after.id, original.id);
    assert.deepEqual(after.messages.map(m => m.body), ["First incident", "New incident"]);
    assert.notEqual(after.revision, original.revision);
    const time = timestamp();
    await assert.rejects(writeCase(documentClient, table, target, original, replyToCase(original, "Old response", true, time),
      time.seconds), ConditionalCheckFailedException);
    const reply = replyToCase(after, "Please add details", false, time);
    await writeCase(documentClient, table, target, after, reply, time.seconds);
    assert.equal(db.writes.at(-1)!.input.Item!.queue, undefined);
    let nextPosition;
    for (let i = 4; i <= 11; i++) {
      db.advance(60);
      const previous = await current();
      const result = await handler(request("POST", { ...ticket("More " + i), category, revision: previous.revision }));
      assert.equal(result.statusCode, 200);
      const item = JSON.parse(result.body!).case;
      assert.equal(!!item.canAddDetails, i < 11);
      const observed = db.writes.at(-1)!.input.Item!.position;
      if (i === 4) nextPosition = observed;
      assert.notEqual(observed, position);
      assert.equal(observed, nextPosition);
      if (i >= 10) {
        const restricted = await current();
        assert.throws(() => replyToCase(restricted, "Another reply", false, timestamp()));
      }
    }
    const last = await current();
    db.advance(60);
    assert.equal((await handler(request("POST", { ...ticket(), category, revision: last.revision }))).statusCode, 409);
    const closed = replyToCase(last, "Final response", true, timestamp());
    await writeCase(documentClient, table, target, last, closed, timestamp().seconds);
    assert.equal((await current()).messages.length, 12);
    assert.equal((await current()).status, "CLOSED");
  });
}

test("the final exchange must close and only a fresh explicit edit can replace that case", async t => {
  const db = database(t);
  await handler(request("POST", ticket()));
  let latest = (await db.current())!;
  for (let i = 1; i <= 6; i++) {
    const time = timestamp();
    if (i === 6) assert.throws(() => replyToCase(latest, "Still open", false, time));
    const reply = replyToCase(latest, "Response", i === 6, time);
    await writeCase(documentClient, table, key, latest, reply, time.seconds);
    latest = reply;
    db.advance(61);
    if (i !== 6) {
      await handler(request("POST", { ...ticket(), revision: latest.revision }));
      latest = (await db.current())!;
    }
  }
  assert.equal(latest.messages.length, 12);
  assert.equal(latest.status, "CLOSED");
  assert.equal((await handler(request("POST", ticket()))).statusCode, 409);
  assert.equal((await handler(request("DELETE", undefined, "viewer", latest.revision))).statusCode, 409);
  const replace = await handler(request("POST", { ...ticket("New case"), revision: latest.revision }));
  assert.equal(replace.statusCode, 200);
  const current = (await db.current())!;
  assert.notEqual(current.id, latest.id);
  assert.equal(current.messages.length, 1);
});

test("TTL delay never exposes expired content and stale writers cannot restore it", async t => {
  const db = database(t);
  await handler(request("POST", ticket()));
  const original = (await db.current())!;
  db.advance(90 * 86400);
  assert.equal(await db.current(), undefined);
  assert.deepEqual(JSON.parse((await handler(request("GET"))).body!), { cases: [] });
  assert.throws(() => replyToCase(original, "Too late", true, timestamp()));
  assert.equal((await handler(request("POST", { ...ticket(), revision: original.revision }))).statusCode, 409);
  assert.equal((await handler(request("POST", ticket()))).statusCode, 200);
  assert.notEqual((await db.current())?.id, original.id);
});

test("concurrent writers get a conflict and database errors never reach a client", async t => {
  t.mock.method(documentClient, "send", async (command: unknown) => {
    if (command instanceof GetCommand) return {};
    if (command instanceof PutCommand) throw new ConditionalCheckFailedException({ message: "private", $metadata: {} });
    throw new Error("unexpected private response");
  });
  const conflict = await handler(request("POST", ticket()));
  assert.equal(conflict.statusCode, 409);
  const retry = await handler(request("GET"));
  assert.equal(retry.statusCode, 503);
  assert.doesNotMatch(retry.body! + conflict.body!, /private/);
});
