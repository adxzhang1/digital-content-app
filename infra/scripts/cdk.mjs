import { spawnSync } from "node:child_process";

// Let CDK resolve the context, region and account as usual. Forward an
// explicit CLI profile to the deployment check, or use the ambient credentials.
const args = process.argv.slice(2);
let profile = "";
let deploying = false;
for (let index = 0; index < args.length; index++) {
  const arg = args[index];
  if (arg === "--") break;
  if (arg === "--profile") profile = args[++index] ?? "";
  else if (arg.startsWith("--profile=")) profile = arg.slice("--profile=".length);
  else if (arg === "deploy" || arg === "watch") deploying = true;
}

const env = { ...process.env };
if (deploying) env.DIGITAL_CONTENT_DEPLOY_PROFILE = profile;
else delete env.DIGITAL_CONTENT_DEPLOY_PROFILE;
const result = spawnSync("cdk", args, { env, stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
