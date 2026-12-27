import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
  const stack = {
    ApiUrl: api, WebBucketName: "test-web-bucket",
    WebDistributionId: "TEST123", WebUrl: "https://example.cloudfront.net"
  };
  writeFileSync(outputs, JSON.stringify({ "DigitalContentApp-dev": stack }));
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
  // Restore mutable assets even if a previous version has the same size.
  const uploads = result.stdout.split("\n").filter(line => line.startsWith("aws s3 "));
  assert.match(uploads[0], /^aws s3 sync .+_next\/static\//);
  assert.match(uploads[1], /^aws s3 cp .+--recursive .+--exclude _next\/static\/\* .+max-age=300/);
  assert.match(uploads[2], /^aws s3 cp .+--include \*\.html --include \*\.txt/);

  // Simulate a prior release. Any unexpected operation (including a write)
  // fails the test. The retention plan must also ignore the current chunk.
  const expected = Object.entries(stack).map(([OutputKey, OutputValue]) => ({ OutputKey, OutputValue }));
  writeFileSync(join(root, "aws"), `#!${process.execPath}
    const [service, operation, ...args] = process.argv.slice(2);
    if (service === 'cloudformation' && operation === 'describe-stacks') {
      console.log(JSON.stringify(${JSON.stringify(expected)}));
    } else if (service === 's3' && operation === 'cp' &&
        args[0] === 's3://test-web-bucket/index.html' && args[1] === '-') {
      process.stdout.write(process.env.HOME_PAGE);
    } else if (service === 's3api' && operation === 'list-objects-v2' && args.includes('--max-items')) {
      console.log(process.env.INVENTORY);
    } else process.exit(1);
  `, { mode: 0o755 });
  const Contents = ["index.html", "old/index.html", "old/__next._tree.txt", "old/image.webp",
    "_next/static/example.js", "_next/static/old.js", "_next/static/recent.js"].map(Key => ({
    Key, LastModified: Key.endsWith("recent.js") ? new Date() : "2020-01-01T00:00:00Z", Size: 100
  }));
  const plan = (home = "", inventory = { Contents }) => spawnSync(
    process.execPath, [script, outputs, "--plan-retention"], {
      encoding: "utf8", env: { PATH: root, HOME_PAGE: home, INVENTORY: JSON.stringify(inventory) }
    }
  );
  assert.match(plan("wrong build").stderr, /does not match/);
  assert.match(plan("", { Contents, NextToken: "page2" }).stderr, /Incomplete inventory/);
  const checked = plan();
  assert.equal(checked.status, 0, checked.stderr);
  const report = JSON.parse(checked.stdout);
  const key = row => row.key;
  assert.deepEqual(report.routesToReview.map(key), ["old/index.html", "old/__next._tree.txt"]);
  assert.deepEqual(report.otherFilesToReview.map(key), ["old/image.webp"]);
  assert.deepEqual(report.oldChunksToReview.map(key), ["_next/static/old.js"]);
  assert.equal(report.recentChunksRetained, 1);
  asset("credentials.pem", "");
  assert.match(publish().stderr, /Refusing to publish/);
});

test("production validates the actual exported API and independently pinned Firebase app", t => {
  const root = mkdtempSync(join(tmpdir(), "publish-prod-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const script = join(root, "infra/scripts/publish-web.mjs");
  mkdirSync(dirname(script), { recursive: true });
  copyFileSync(new URL("../scripts/publish-web.mjs", import.meta.url), script);
  // Resolve the parser from the repository's existing TypeScript installation.
  symlinkSync(new URL("../scripts/check-web-config.mjs", import.meta.url),
    join(dirname(script), "check-web-config.mjs"));
  const outputs = join(root, "outputs.json");
  const api = "https://production.execute-api.us-west-2.amazonaws.com";
  writeFileSync(outputs, JSON.stringify({ "DigitalContentApp-prod": {
    ApiUrl: api, WebBucketName: "production-web-bucket",
    WebDistributionId: "PROD123", WebUrl: "https://production.cloudfront.net"
  } }));
  const site = join(root, "apps/web/out");
  for (const file of ["index.html", "404.html", "profiles/view/index.html", "profiles/view/posts/view/index.html"]) {
    mkdirSync(dirname(join(site, file)), { recursive: true });
    writeFileSync(join(site, file), "");
  }
  const scripts = join(site, "_next/static");
  mkdirSync(scripts, { recursive: true });
  const app = join(scripts, "app.js");
  const firebase = {
    apiKey: "approved-api-key", authDomain: "published.firebaseapp.com",
    projectId: "published", appId: "1:0123456789:web:approved"
  };
  function run(config) {
    return spawnSync(process.execPath, [script, outputs, "--dry-run"], {
      encoding: "utf8", env: { PATH: "", ORBIT_PROD_FIREBASE_CONFIG: config }
    });
  }
  const approved = JSON.stringify(firebase);
  writeFileSync(app, `const url="${api}", settings=${approved};`);
  assert.match(run().stderr, /Set ORBIT_PROD_FIREBASE_CONFIG/);
  assert.match(run("bad-json").stderr, /Set ORBIT_PROD_FIREBASE_CONFIG/);
  assert.match(run(approved).stderr, /Could not verify/);
  // Representative minified export and a formatted copy with reordered keys.
  writeFileSync(app, `let b={apiBaseUrl:function(a,b){if(!a)throw Error(b);return a}("${api}","NEXT_PUBLIC_API_URL"),firebase:{apiKey:"approved-api-key",authDomain:"published.firebaseapp.com",projectId:"published",appId:"1:0123456789:web:approved"}};`);
  const result = run(approved);
  assert.equal(result.status, 0, result.stderr);
  const stale = join(scripts, "stale.js");
  writeFileSync(stale, `const config = { "firebase": ${approved}, "apiBaseUrl": "${api}" };`);
  assert.equal(run(approved).status, 0);
  writeFileSync(stale, `const config = { firebase: ${approved}, apiBaseUrl: "https://dev.example.test" };`);
  assert.match(run(approved).stderr, /NEXT_PUBLIC_API_URL/);
  for (const field of Object.keys(firebase)) {
    const mixed = JSON.stringify({ ...firebase, [field]: "development-config" });
    writeFileSync(stale, `const config = { apiBaseUrl: "${api}", firebase: ${mixed} };`);
    const refusal = run(approved);
    assert.match(refusal.stderr, /differ from ORBIT_PROD_FIREBASE_CONFIG/);
    assert.doesNotMatch(refusal.stderr, /approved-api-key|development-config/);
  }
});
