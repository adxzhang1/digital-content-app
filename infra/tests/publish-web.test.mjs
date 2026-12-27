import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

test("publisher validates the export, API endpoint and destination before any writes", t => {
  const root = mkdtempSync(join(tmpdir(), "publish-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const script = join(root, "infra/scripts/publish-web.mjs");
  mkdirSync(dirname(script), { recursive: true });
  copyFileSync(new URL("../scripts/publish-web.mjs", import.meta.url), script);
  const outputs = join(root, "outputs.json");
  const api = "https://example.execute-api.us-west-2.amazonaws.com";
  writeFileSync(outputs, JSON.stringify({
    "DigitalContentApp-dev": {
      ApiUrl: api, WebBucketName: "test-web-bucket",
      WebDistributionId: "TEST123", WebUrl: "https://example.cloudfront.net"
    }
  }));
  const publish = () => spawnSync(process.execPath, [script, outputs, "--dry-run"], {
    encoding: "utf8", env: { PATH: "" }
  });
  function asset(file, value) {
    const path = join(root, "apps/web/out", file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, value);
  }
  asset("index.html", "");
  assert.match(publish().stderr, /Missing 404.html/);
  for (const file of ["404.html", "profiles/view/index.html", "profiles/view/posts/view/index.html"]) {
    asset(file, "");
  }
  asset("_next/static/example.js", "https://wrong.example.com");
  assert.match(publish().stderr, /NEXT_PUBLIC_API_URL/);
  asset("_next/static/example.js", api);
  const result = publish();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /immutable[\s\S]+s-maxage=60[\s\S]+create-invalidation/);
  assert.doesNotMatch(result.stdout, /--delete/);
  asset("credentials.pem", "");
  assert.match(publish().stderr, /Refusing to publish/);
});
