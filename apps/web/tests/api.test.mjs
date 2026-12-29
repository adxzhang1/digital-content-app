import assert from "node:assert/strict";
import test from "node:test";

process.env.NEXT_PUBLIC_API_URL = "https://example.test/stage/";
const { apiFetch } = await import("../src/lib/api.ts");

test("public reads preserve the API path and query without adding private headers", async t => {
  const send = t.mock.method(globalThis, "fetch", async () => new Response());
  await apiFetch("/discover?cursor=a%2Fb");
  const request = new Request(...send.mock.calls[0].arguments);
  assert.equal(request.url, "https://example.test/stage/discover?cursor=a%2Fb");
  assert.equal(request.method, "GET");
  assert.equal(request.cache, "default");
  assert.equal(request.headers.has("authorization"), false);
  assert.equal(request.headers.has("content-type"), false);
  assert.throws(() => apiFetch("https://other.test/post", { token: "fixture" }), /API path/);
  assert.equal(send.mock.callCount(), 1);
});

test("private writes send JSON once and leave errors and response bodies to the caller", async t => {
  const response = Response.json({ code: "STALE" }, { status: 409 });
  const send = t.mock.method(globalThis, "fetch", async () => response);
  const body = { caption: "Over the ridge", publicPreview: "" };
  const result = await apiFetch("/posts/123", { method: "PATCH", token: "fixture", body });
  assert.equal(send.mock.callCount(), 1);
  const request = new Request(...send.mock.calls[0].arguments);
  assert.equal(request.method, "PATCH");
  assert.equal(request.cache, "no-store");
  assert.equal(request.headers.get("authorization"), "Bearer fixture");
  assert.equal(request.headers.get("content-type"), "application/json");
  assert.deepEqual(await request.json(), body);
  assert.equal(result, response);
  assert.equal(result.bodyUsed, false);
});

test("navigation and timeout can each cancel an in-flight request", async t => {
  const send = t.mock.method(globalThis, "fetch", async () => new Response());
  const deadline = new AbortController();
  t.mock.method(AbortSignal, "timeout", ms => {
    assert.equal(ms, 12_000);
    return deadline.signal;
  });
  const page = new AbortController();
  await apiFetch("/feed", { signal: page.signal, timeoutMs: 12_000 });
  await apiFetch("/feed", { signal: new AbortController().signal, timeoutMs: 12_000 });
  const [first, second] = send.mock.calls.map(call => call.arguments[1].signal);
  page.abort("leaving");
  assert.equal(first.reason, "leaving");
  assert.equal(second.aborted, false);
  deadline.abort("timeout");
  assert.equal(first.reason, "leaving");
  assert.equal(second.reason, "timeout");
});
