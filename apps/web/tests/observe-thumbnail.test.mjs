import assert from "node:assert/strict";
import test from "node:test";
import { observeThumbnail } from "../src/features/profile/observe-thumbnail.ts";

test("grid tiles share an observer and skip brief intersections without leaking callbacks", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const targets = new Set();
  let notify;
  let created = 0;
  globalThis.IntersectionObserver = class {
    constructor(callback) {
      created++;
      notify = (target, isIntersecting) => callback([{ target, isIntersecting }]);
    }
    observe(tile) { targets.add(tile); }
    unobserve(tile) { assert.ok(targets.delete(tile)); }
  };
  t.after(() => { delete globalThis.IntersectionObserver; });

  const loaded = [];
  const initial = {}, skipped = {}, removed = {};
  const cleanup = observeThumbnail(initial, () => loaded.push("initial"));
  const stop = observeThumbnail(removed, () => loaded.push("removed"));
  observeThumbnail(skipped, () => loaded.push("skipped"));
  assert.equal(created, 1);
  notify(initial, true);
  assert.deepEqual(loaded, ["initial"]);
  cleanup();

  for (const tile of [skipped, removed]) {
    notify(tile, false);
    notify(tile, true);
  }
  t.mock.timers.tick(20);
  notify(skipped, false);
  stop();
  t.mock.timers.tick(100);
  assert.deepEqual(loaded, ["initial"]);
  assert.deepEqual([...targets], [skipped]);

  notify(skipped, true);
  t.mock.timers.tick(100);
  assert.deepEqual(loaded, ["initial", "skipped"]);
  assert.equal(targets.size, 0);
});
