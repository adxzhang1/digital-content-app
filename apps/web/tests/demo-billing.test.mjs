import test from "node:test";
import assert from "node:assert/strict";
import {
  beginCheckout,
  demoBilling,
  isActive,
  periodEnd,
} from "../src/features/billing/demo-billing.ts";

const member = { userId: "u1", profileId: "p1" };
const creator = { profileId: "p2", username: "alice" };
const start = Date.parse("2028-01-31T12:30:00Z");
const feb = Date.parse("2028-02-29T12:30:00Z");
const march = Date.parse("2028-03-31T12:30:00Z");
function setup() {
  const map = new Map();
  const storage = {
    getItem: (key) => map.get(key),
    setItem: (key, value) => map.set(key, value),
  };
  const session = beginCheckout(member, creator, start);
  return {
    storage,
    api: demoBilling(storage, member),
    action: { type: "checkout", session, outcome: "approved" },
  };
}

test("declining, abandoning or expiring checkout never creates a membership", () => {
  const { api, action } = setup();
  assert.deepEqual(api.list(), []);
  assert.throws(
    () => api.submit({ ...action, outcome: "declined" }, start),
    /declined/,
  );
  assert.throws(() => api.submit(action, action.session.expiresAt), /expired/);
  assert.deepEqual(api.list(), []);
});
test("checkout is scoped to the member and safe to retry", () => {
  const { storage, api, action } = setup();
  const other = demoBilling(storage, { userId: "u3", profileId: "p3" });
  assert.throws(() => beginCheckout(member, { ...creator, profileId: "p1" }));
  assert.throws(() => other.submit(action, start));
  api.submit(action, start);
  assert.equal(api.submit(action, start + 1).length, 1);
  assert.throws(
    () =>
      api.submit(
        { ...action, session: beginCheckout(member, creator, start) },
        start,
      ),
    /already/,
  );
  assert.equal(demoBilling(storage, member).list().length, 1);
  assert.deepEqual(other.list(), []);
});
test("cancel keeps the current period, resume restores automatic renewal, expired memberships can rejoin", () => {
  const { api, action } = setup();
  const [{ id }] = api.submit(action, start);
  assert.equal(periodEnd(start, start), feb);
  assert.equal(periodEnd(start, feb), march);
  assert.equal(api.submit({ type: "cancel", id }, start + 1)[0].cancelAt, feb);
  assert.equal(api.submit({ type: "resume", id }, feb - 1)[0].cancelAt, null);
  const [record] = api.submit({ type: "cancel", id }, feb);
  assert.equal(record.cancelAt, march);
  assert.ok(isActive(record, march - 1));
  assert.ok(!isActive(record, march));
  assert.throws(() => api.submit({ type: "resume", id }, march), /ended/);
  const records = api.submit(
    { ...action, session: beginCheckout(member, creator, march) },
    march,
  );
  assert.equal(records.filter((item) => isActive(item, march)).length, 1);
});
test("storage errors never report successful checkout", () => {
  const { storage, api, action } = setup();
  storage.setItem = () => {
    throw new Error("quota");
  };
  assert.throws(() => api.submit(action, start), /save/);
  assert.deepEqual(api.list(), []);
});
