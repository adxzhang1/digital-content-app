import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [outputFile, option, ...extra] = process.argv.slice(2);
if (!outputFile || extra.length || ![undefined, "--dry-run", "--plan-retention"].includes(option)) {
  throw new Error("Usage: npm run publish:web -- /absolute/path/to/outputs.json [--dry-run | --plan-retention]");
}
const entries = Object.entries(JSON.parse(readFileSync(outputFile, "utf8")));
const [stackName, stack] = entries[0] ?? [];
if (entries.length !== 1 || !/^DigitalContentApp-(dev|prod)$/.test(stackName)) {
  throw new Error("Supply CDK outputs from a single DigitalContentApp stack.");
}
const { ApiUrl, WebBucketName, WebDistributionId, WebUrl } = stack;
if (!/^[a-z0-9-]{3,63}$/.test(WebBucketName) ||
    !/^[A-Z0-9]+$/.test(WebDistributionId) ||
    !/^https:\/\/[a-z0-9]+\.cloudfront\.net$/.test(WebUrl) ||
    !/^https:\/\/[a-z0-9]+\.execute-api\.[a-z0-9-]+\.amazonaws\.com$/.test(ApiUrl)) {
  throw new Error("Missing or malformed deployment outputs.");
}

const site = fileURLToPath(new URL("../../apps/web/out/", import.meta.url));
const files = readdirSync(site, { recursive: true });
for (const file of ["index.html", "404.html", "profiles/view/index.html", "profiles/view/posts/view/index.html"]) {
  if (!files.includes(file)) throw new Error(`Missing ${file}. Rebuild the static export.`);
}
if (files.some(file => /(^|\/)\.env|\.(pem|p12|key|map)$/i.test(file))) {
  throw new Error("Refusing to publish private files or source maps.");
}
const scripts = files.filter(file => file.startsWith("_next/static/") && file.endsWith(".js"));
if (stackName === "DigitalContentApp-prod") {
  const { checkProductionExport } = await import("./check-web-config.mjs");
  checkProductionExport(scripts.map(file => readFileSync(join(site, file), "utf8")), ApiUrl);
} else if (!scripts.some(file => readFileSync(join(site, file)).includes(ApiUrl))) {
  throw new Error(`Rebuild with NEXT_PUBLIC_API_URL=${ApiUrl} before publishing to ${stackName}.`);
}

const dryRun = option === "--dry-run";
if (!dryRun) {
  // Check the active AWS account and region before sending any data.
  const outputs = JSON.parse(execFileSync("aws", [
    "cloudformation", "describe-stacks", "--stack-name", stackName,
    "--query", "Stacks[0].Outputs", "--output", "json", "--no-cli-pager"
  ], { encoding: "utf8" }));
  for (const key of ["ApiUrl", "WebBucketName", "WebDistributionId", "WebUrl"]) {
    if (!outputs.some(item => item.OutputKey === key && item.OutputValue === stack[key])) {
      throw new Error(`${key} does not match the deployed stack. Refresh the CDK outputs.`);
    }
  }
}

function aws(...args) {
  if (dryRun) console.log("aws", ...args);
  else execFileSync("aws", [...args, "--no-cli-pager"], { stdio: "inherit" });
}

// Keep old chunks available to clients with a previous page open. Send public
// assets before replacing any route HTML or router payloads.
const target = `s3://${WebBucketName}/`;
if (option === "--plan-retention") {
  // Comparing an offline release with the wrong remote build could flag active
  // files for retirement. This mode only reads the site bucket.
  const home = execFileSync("aws", [
    "s3", "cp", target + "index.html", "-", "--only-show-errors", "--no-cli-pager"
  ]);
  if (!home.equals(readFileSync(join(site, "index.html")))) {
    throw new Error("The local export does not match the deployed home page. Restore that build first.");
  }
  const inventory = JSON.parse(execFileSync("aws", [
    "s3api", "list-objects-v2", "--bucket", WebBucketName,
    "--max-items", "10000", "--output", "json", "--no-cli-pager"
  ], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }));
  if (inventory.NextToken || inventory.IsTruncated || !Array.isArray(inventory.Contents)) {
    throw new Error("Incomplete inventory. Review the web bucket separately.");
  }
  const current = new Set(files);
  const cutoff = Date.now() - 30 * 86_400_000;
  const report = {
    stackName, routesToReview: [], otherFilesToReview: [], oldChunksToReview: [],
    recentChunksRetained: 0
  };
  for (const { Key, LastModified, Size } of inventory.Contents) {
    if (current.has(Key) || Key.endsWith("/")) continue;
    const entry = { key: Key, modified: LastModified, bytes: Size };
    if (Key.startsWith("_next/static/")) {
      if (Date.parse(LastModified) < cutoff) report.oldChunksToReview.push(entry);
      else report.recentChunksRetained++;
    } else if (/(^|\/)(index\.html|index\.txt|__next\.[^/]+\.txt)$/.test(Key)) {
      report.routesToReview.push(entry);
    } else report.otherFilesToReview.push(entry);
  }
  console.log(JSON.stringify(report, null, 2));
} else {
  publish();
}

function publish() {
  const common = ["--no-follow-symlinks", "--only-show-errors", "--exclude", "*.DS_Store"];
  aws("s3", "sync", join(site, "_next/static/"), target + "_next/static/", ...common,
    "--cache-control", "public,max-age=31536000,immutable");
  // Restoring an older export can change an image without changing its
  // length. Sync can skip that object when the destination is newer.
  aws("s3", "cp", site, target, "--recursive", ...common, "--exclude", "_next/static/*",
    "--exclude", "*.html", "--exclude", "*.txt", "--cache-control", "public,max-age=300");
  aws("s3", "cp", site, target, "--recursive", ...common, "--exclude", "*",
    "--include", "*.html", "--include", "*.txt", "--exclude", "_next/static/*",
    "--cache-control", "public,max-age=0,s-maxage=60,must-revalidate");
  aws("cloudfront", "create-invalidation", "--distribution-id", WebDistributionId, "--paths", "/*",
    "--query", "Invalidation.Id", "--output", "text");
  console.log(dryRun ? "Dry run complete" : "Published", WebUrl);
}
