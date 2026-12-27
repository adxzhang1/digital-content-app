import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [outputFile, option] = process.argv.slice(2);
if (!outputFile || (option && option !== "--dry-run")) {
  throw new Error("Usage: npm run publish:web -- /absolute/path/to/outputs.json [--dry-run]");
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
if (!files.some(file => file.startsWith("_next/static/") && file.endsWith(".js") &&
    readFileSync(join(site, file)).includes(ApiUrl))) {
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
const common = ["--no-follow-symlinks", "--only-show-errors", "--exclude", "*.DS_Store"];
aws("s3", "sync", join(site, "_next/static/"), target + "_next/static/", ...common,
  "--cache-control", "public,max-age=31536000,immutable");
aws("s3", "sync", site, target, ...common, "--exclude", "_next/static/*",
  "--exclude", "*.html", "--exclude", "*.txt", "--cache-control", "public,max-age=300");
aws("s3", "cp", site, target, "--recursive", ...common, "--exclude", "*",
  "--include", "*.html", "--include", "*.txt", "--exclude", "_next/static/*",
  "--cache-control", "public,max-age=0,s-maxage=60,must-revalidate");
aws("cloudfront", "create-invalidation", "--distribution-id", WebDistributionId, "--paths", "/*",
  "--query", "Invalidation.Id", "--output", "text");
console.log(dryRun ? "Dry run complete" : "Published", WebUrl);
