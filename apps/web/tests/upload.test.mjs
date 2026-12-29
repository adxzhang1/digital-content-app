import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { uploadToStorage } from "../src/lib/upload.ts";

const file = new File(["photo"], "photo.webp", { type: "image/webp" });
const target = { url: "https://storage.example.test/", fields: { key: "photo", policy: "signed" } };

function start(t, options = {}) {
  const controller = new AbortController();
  const progress = [];
  const request = {
    upload: {},
    open: t.mock.fn(),
    send: t.mock.fn(),
    abort: t.mock.fn(() => request.onabort()),
  };
  globalThis.XMLHttpRequest = class { constructor() { return request; } };
  t.after(() => { delete globalThis.XMLHttpRequest; });
  const result = uploadToStorage(file, target, {
    signal: controller.signal,
    timeoutMs: 120_000,
    onProgress: fraction => progress.push(fraction),
    failureMessage: "Failed",
    timeoutMessage: "Timed out",
    ...options,
  });
  return { request, result, progress, controller };
}

test("uploads only the signed form and file, using the multipart total for progress", async t => {
  const { request, result, progress, controller } = start(t);
  assert.deepEqual(request.open.mock.calls[0].arguments, ["POST", target.url]);
  assert.equal(request.timeout, 120_000);
  const [body] = request.send.mock.calls[0].arguments;
  assert.deepEqual([...body], [...Object.entries(target.fields), ["file", file]]);
  request.upload.onprogress({ lengthComputable: false });
  request.upload.onprogress({ lengthComputable: true, loaded: 20, total: 80 });
  request.status = 204;
  request.onload();
  await result;
  assert.deepEqual(progress, [0.25, 1]);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("failed responses, network errors and timeouts reject with the configured message", async t => {
  for (const event of ["load", "error", "timeout"]) {
    const { request, result, progress, controller } = start(t);
    request.status = 403;
    request["on" + event]();
    await assert.rejects(result, event === "timeout" ? /Timed out/ : /Failed/);
    assert.deepEqual(progress, []);
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  }
});

test("cancellation stops the request and preserves the chosen cancellation reason", async t => {
  const { result, controller, request } = start(t);
  controller.abort(new Error("Stop post"));
  await assert.rejects(result, /Stop post/);
  assert.equal(request.abort.mock.callCount(), 1);
  const avatar = start(t, { cancelMessage: "Stop photo" });
  avatar.controller.abort();
  await assert.rejects(avatar.result, /Stop photo/);
  const canceled = start(t, { signal: AbortSignal.abort() });
  await assert.rejects(canceled.result, { name: "AbortError" });
  assert.equal(canceled.request.send.mock.callCount(), 0);
});
