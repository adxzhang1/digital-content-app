import assert from "node:assert/strict";
import test from "node:test";
import { mutedCreatorsStore } from "../src/features/social/muted-creators.ts";

function browser(t) {
  const window = new EventTarget();
  const data = new Map();
  window.localStorage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  };
  globalThis.window = window;
  t.after(() => { delete globalThis.window; });
  return {
    data,
    storage: window.localStorage,
    notify: key => window.dispatchEvent(Object.assign(new Event("storage"), { key })),
  };
}

test("guest and account preferences stay separate and independent of handle changes", t => {
  browser(t);
  const guest = mutedCreatorsStore();
  const member = mutedCreatorsStore("guest");
  const other = mutedCreatorsStore("another");
  guest.mute("orbit-trails", "trails");
  member.mute("p_1", "trails");
  member.mute("p_1", "trail-guide");
  assert.deepEqual([...mutedCreatorsStore("guest").getSnapshot()], [["p_1", "trail-guide"]]);
  assert.deepEqual([...guest.getSnapshot()], [["orbit-trails", "trails"]]);
  assert.equal(other.getSnapshot().size, 0);
  member.unmute("p_1");
  assert.equal(guest.getSnapshot().size, 1);
  assert.equal(member.getSnapshot().size, 0);
});

test("same-tab subscribers see changes once and snapshots remain stable and immutable across edits", t => {
  const { data } = browser(t);
  const menu = mutedCreatorsStore("me");
  const feed = mutedCreatorsStore("me");
  let changes = 0;
  const stop = feed.subscribe(() => changes++);
  const empty = feed.getSnapshot();
  assert.equal(empty, feed.getSnapshot());
  menu.mute("p_1", "trails");
  const first = feed.getSnapshot();
  menu.mute("p_1", "trails");
  menu.unmute("p_2");
  assert.equal(changes, 1);
  assert.equal(first, feed.getSnapshot());
  assert.equal(empty.size, 0);
  menu.unmute("p_1");
  assert.equal(data.size, 0);
  assert.equal(feed.getSnapshot(), empty);
  assert.equal(first.size, 1);
  stop();
  menu.mute("p_1", "trails");
  assert.equal(changes, 2);
});

test("cross-tab edits, storage clearing and unsubscribing respect the current account", t => {
  const { data, notify } = browser(t);
  const menu = mutedCreatorsStore("me");
  menu.mute("p_1", "trails");
  const [key] = data.keys();
  const feed = mutedCreatorsStore("me");
  const seen = [];
  const stop = feed.subscribe(() => seen.push([...feed.getSnapshot().keys()]));
  mutedCreatorsStore("other").mute("p_2", "unrelated");
  notify("unrelated");
  data.set(key, JSON.stringify([["p_2", "lakes"]]));
  notify(key);
  menu.mute("p_3", "coast");
  data.clear();
  notify(null);
  stop();
  notify(key);
  assert.deepEqual(seen, [["p_2"], ["p_2", "p_3"], []]);
});

test("limits never silently evict a muted creator and damaged entries are ignored", t => {
  const { data } = browser(t);
  const menu = mutedCreatorsStore();
  menu.mute("p_1", "trails");
  const [key] = data.keys();
  for (const raw of ["{", "null", "[]", "{}", " ".repeat(32_769)]) {
    data.set(key, raw);
    assert.equal(menu.getSnapshot().size, 0);
  }
  data.set(key, JSON.stringify([[], ["p_1", "trails"], ["bad", "<name>"], [null, "foo"]]));
  assert.deepEqual([...menu.getSnapshot()], [["p_1", "trails"]]);
  assert.throws(() => menu.mute("bad", "a".repeat(33)), /couldn’t be muted/);
  const over = Array.from({ length: 201 }, (_, i) => ["p_" + i, "trails"]);
  data.set(key, JSON.stringify(over));
  assert.equal(menu.getSnapshot().size, 200);
  assert.throws(() => menu.mute("p_new", "newcomer"), /200/);
  assert.equal(menu.getSnapshot().get("p_0"), "trails");
  menu.unmute("p_0");
  menu.mute("p_new", "newcomer");
  assert.equal(menu.getSnapshot().get("p_new"), "newcomer");
});

test("denied storage never reports success or overwrites the last known good snapshot", t => {
  const { storage } = browser(t);
  const menu = mutedCreatorsStore();
  menu.mute("p_1", "trails");
  const previous = menu.getSnapshot();
  const denied = () => { throw new Error("storage denied"); };
  let changes = 0;
  const stop = menu.subscribe(() => changes++);
  storage.setItem = denied;
  storage.removeItem = denied;
  assert.throws(() => menu.mute("p_2", "lakes"), /browser/);
  assert.throws(() => menu.unmute("p_1"), /browser/);
  storage.getItem = denied;
  assert.throws(() => menu.unmute("p_1"), /browser/);
  assert.equal(menu.getSnapshot(), previous);
  assert.equal(mutedCreatorsStore().getSnapshot().size, 0);
  assert.equal(changes, 0);
  stop();
});
