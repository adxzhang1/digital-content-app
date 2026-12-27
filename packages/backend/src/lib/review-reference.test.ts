import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { z } from "zod";
import { readReference, reference, StaleReview } from "./review-reference.js";

const mod = {
  user: { firebaseUid: "test", userId: "u_a", profileId: "p_a" }, key: randomBytes(32), checks: []
};
const schema = z.object({ sk: z.string() });
const data = { sk: "POST#post_id#USER#privateReporter" };

test("queue references are opaque, scoped to the moderator, grant and workflow step", async () => {
  const token = await reference(mod, "report", data);
  assert.notEqual(token, await reference(mod, "report", data));
  assert.ok(!token.includes("privateReporter"));
  assert.deepEqual(await readReference(mod, "report", token, schema), data);
  for (const other of ["inbox", "decision", "history"] as const) {
    await assert.rejects(readReference(mod, other, token, schema), StaleReview);
  }
  const changed = { ...mod, user: { ...mod.user, userId: "u_b" } };
  await assert.rejects(readReference(changed, "report", token, schema), StaleReview);
  await assert.rejects(readReference({ ...mod, key: randomBytes(32) }, "report", token, schema), StaleReview);
  await assert.rejects(readReference(mod, "report", "invalid", schema), StaleReview);
});

test("a reviewer must reload after the 15 minute review window", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const token = await reference(mod, "inbox", data);
  t.mock.timers.tick(15 * 60 * 1000);
  await assert.rejects(readReference(mod, "inbox", token, schema), StaleReview);
});
