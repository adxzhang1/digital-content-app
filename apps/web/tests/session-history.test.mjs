import assert from "node:assert/strict";
import test from "node:test";
import { completeSignOut, guardSessionHistory, recordSession } from "../src/features/auth/session-history.ts";

function browser() {
  const page = new EventTarget();
  const values = new Map();
  const attributes = new Set();
  let paused = 0;
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  Object.assign(page, {
    crypto,
    localStorage: storage,
    document: {
      documentElement: {
        setAttribute: name => attributes.add(name),
        removeAttribute: name => attributes.delete(name),
      },
      querySelectorAll: () => [{ pause: () => paused++ }],
    },
  });
  const session = {
    rendered: null, uid: undefined, restarts: 0, page, storage, values,
    get concealed() { return attributes.has("data-session-pending"); },
    get paused() { return paused; },
    notify(uid) {
      session.uid = uid;
      session.rendered = recordSession(page, session.rendered, uid);
    },
    fire(type, persisted = true) {
      page.dispatchEvent(Object.assign(new Event(type), { persisted }));
    },
  };
  session.dispose = guardSessionHistory(page, () => session.rendered, () => session.uid, () => session.restarts++);
  return session;
}

test("guests have no marker and ordinary focus, switching and initial loads leave the screen alone", () => {
  const state = browser();
  state.notify(undefined);
  state.fire("pagehide");
  assert.equal(state.values.size, 0);
  assert.equal(state.concealed, false);
  state.fire("pageshow");
  state.notify("private-identifier");
  assert.equal(state.values.size, 1);
  assert.ok(![...state.values].flat().join().includes("private-identifier"));
  state.values.clear();
  state.fire("pageshow", false);
  state.fire("blur");
  state.fire("visibilitychange");
  state.fire("focus");
  assert.equal(state.paused, 0);
  assert.equal(state.concealed, false);
  assert.equal(state.restarts, 0);
});

test("the same session returns without a restart even when other tabs open and close", () => {
  const state = browser();
  state.notify("account");
  const original = state.rendered;
  state.fire("pagehide");
  assert.equal(state.concealed, true);
  assert.equal(state.paused, 1);
  const other = recordSession(state.page, null, "account");
  assert.deepEqual(other, original);
  state.fire("pageshow");
  assert.equal(state.concealed, false);
  assert.equal(state.restarts, 0);
  state.fire("pagehide", false);
  state.fire("pageshow", false);
  assert.equal(state.concealed, false);
  state.dispose();
  state.fire("pagehide");
  assert.equal(state.concealed, false);
});

test("an intervening sign-out cannot be hidden by a delayed notification or rapid re-login", () => {
  for (const next of [undefined, "other", "original"]) {
    const state = browser();
    state.notify("original");
    const old = state.rendered;
    const otherTab = recordSession(state.page, null, "original");
    state.fire("pagehide");
    recordSession(state.page, otherTab, undefined);
    assert.equal(state.values.size, 0);
    const current = recordSession(state.page, null, next);
    // This tab still has its old Firebase user, even on the first frame.
    state.fire("pageshow");
    state.fire("pageshow");
    assert.equal(state.concealed, true);
    assert.equal(state.restarts, 1);
    recordSession(state.page, old, undefined);
    if (next) assert.deepEqual(recordSession(state.page, null, next), current);
  }
});

test("an explicit sign-out clears a newer session even if its own tab missed a rapid re-login", () => {
  const state = browser();
  state.notify("original");
  const oldTab = state.rendered;
  state.notify(undefined);
  state.notify("original");
  state.fire("pagehide");
  recordSession(state.page, oldTab, undefined);
  assert.equal(state.values.size, 1);
  completeSignOut(state.page);
  state.fire("pageshow");
  assert.equal(state.concealed, true);
  assert.equal(state.restarts, 1);
});

test("a sign-out racing pagehide cannot be adopted as the original session", () => {
  const state = browser();
  state.notify("one");
  recordSession(state.page, state.rendered, "two");
  state.fire("pagehide");
  state.notify("two");
  state.fire("pageshow");
  assert.equal(state.restarts, 1);
  assert.equal(state.concealed, true);
  const stale = browser();
  stale.notify("one");
  stale.uid = undefined;
  stale.fire("pageshow");
  assert.equal(stale.concealed, true);
  assert.equal(stale.restarts, 1);
});

test("blocked, cleared or newly unavailable storage conceals only restored signed-in documents", () => {
  for (const blocked of ["open", "write", "read", "cleared"]) {
    const state = browser();
    const denied = () => { throw new DOMException("Unavailable", "SecurityError"); };
    if (blocked === "open") Object.defineProperty(state.page, "localStorage", { get: denied });
    if (blocked === "write") state.storage.setItem = denied;
    state.notify("account");
    state.fire("pageshow", false);
    assert.equal(state.restarts, 0);
    state.fire("pagehide");
    if (blocked === "read") state.storage.getItem = denied;
    if (blocked === "cleared") state.values.clear();
    state.fire("pageshow");
    assert.equal(state.concealed, true);
    assert.equal(state.restarts, 1);
    state.dispose();
    assert.equal(state.concealed, false);
    completeSignOut(state.page);
  }
});
