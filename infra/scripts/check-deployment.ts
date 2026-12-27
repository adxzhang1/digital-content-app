import { spawnSync } from "node:child_process";

const defaults = { videoUploadsPerDay: 20, imageUploadMiBPerDay: 1024 };
type Limit = keyof typeof defaults;

function parseLimit(key: Limit, raw: unknown) {
  const value = typeof raw === "string" && raw.trim() ? Number(raw) : raw;
  const max = key === "imageUploadMiBPerDay" ? 2 ** 31 : Number.MAX_SAFE_INTEGER;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new Error(`Expected -c ${key} to be an integer between 0 and ${max}.`);
  }
  return value;
}

// Keep an explicitly requested default distinct from an omitted context key.
export function resolveUploadLimits(context: Partial<Record<Limit, unknown>>) {
  const { videoUploadsPerDay, imageUploadMiBPerDay } = context;
  return {
    videoConfigured: videoUploadsPerDay !== undefined,
    imageConfigured: imageUploadMiBPerDay !== undefined,
    videoUploadsPerDay: videoUploadsPerDay === undefined ? defaults.videoUploadsPerDay :
      parseLimit("videoUploadsPerDay", videoUploadsPerDay),
    imageUploadMiBPerDay: imageUploadMiBPerDay === undefined ? defaults.imageUploadMiBPerDay :
      parseLimit("imageUploadMiBPerDay", imageUploadMiBPerDay)
  };
}

interface Target {
  stackName: string;
  profile: string;
  account?: string;
  region?: string;
  budgetConfigured: boolean;
  billingConfigured: boolean;
  uploads: ReturnType<typeof resolveUploadLimits>;
}

function runAws(args: string[]) {
  return spawnSync("aws", args, { encoding: "utf8", timeout: 30_000 });
}

/** Protect billing, alerts and lower upload limits. Never read SSM values. */
export function checkDeployment(target: Target, run = runAws) {
  const { stackName, profile, account, region, uploads } = target;
  if (target.budgetConfigured && target.billingConfigured &&
      uploads.videoConfigured && uploads.imageConfigured) return;
  if (!account || !region) {
    throw new Error("CDK must resolve an AWS account and region to check billing, budget alerts and upload limits.");
  }
  const options = [
    "--region", region, ...(profile ? ["--profile", profile] : []),
    "--output", "json", "--no-cli-pager"
  ];

  function read(service: string, operation: string, ...args: string[]): unknown {
    const result = run([service, operation, ...args, ...options]);
    if (result.status !== 0) {
      // A new stack has no resources. Permission and connection failures must
      // never masquerade as a first deployment.
      if (operation === "list-stack-resources" &&
          result.stderr?.includes("ValidationError") &&
          result.stderr.includes(`Stack with id ${stackName} does not exist`)) {
        return [];
      }
      throw new Error(`Could not verify ${stackName}. Check AWS CLI access to ${service} ${operation} in ${region}.`);
    }
    return JSON.parse(result.stdout);
  }

  if (read("sts", "get-caller-identity", "--query", "Account") !== account) {
    throw new Error("The AWS CLI and CDK accounts differ. Check the deployment profile.");
  }
  const resources = read("cloudformation", "list-stack-resources", "--stack-name", stackName,
    "--query", "StackResourceSummaries");
  if (!Array.isArray(resources) || resources.some(item =>
    typeof item?.ResourceType !== "string" || typeof item.LogicalResourceId !== "string")) {
    throw new Error(`Could not identify functions or budget alerts for ${stackName}.`);
  }
  if (!target.budgetConfigured && resources.some(item => item.ResourceType === "AWS::Budgets::Budget")) {
    throw new Error(
      `${stackName} already has a budget. Include -c budgetEmail=... and -c budgetUsd=... to preserve its alerts.`
    );
  }
  function checkLimit(key: Limit, raw: unknown) {
    // Legacy functions without the variable use the backend's default.
    if (raw === null) return;
    if (typeof raw !== "string") throw new Error(`Could not read ${key} for ${stackName}.`);
    const current = parseLimit(key, raw);
    if (uploads[key] > current) {
      throw new Error(
        `${stackName} would raise ${key} from ${current} to ${uploads[key]}. ` +
        `Pass -c ${key}=${current} to keep the limit or set the intended increase explicitly.`
      );
    }
  }

  // Posts and avatars debit one shared image quota. Either function might
  // still have a stricter limit after a partial release.
  for (const item of resources) {
    if (item.ResourceType !== "AWS::Lambda::Function") continue;
    const post = item.LogicalResourceId.startsWith("CreatePostUploadHandler");
    const picture = item.LogicalResourceId.startsWith("CreateProfilePictureUploadHandler");
    const checkVideo = post && !uploads.videoConfigured;
    const checkImage = (post || picture) && !uploads.imageConfigured;
    if (!checkVideo && !checkImage) continue;
    const fn = item.PhysicalResourceId;
    if (!fn || typeof fn !== "string") throw new Error(`Missing upload function in ${stackName}.`);
    const config = read("lambda", "get-function-configuration", "--function-name", fn,
      "--query", "{bucket:Environment.Variables.MEDIA_BUCKET_NAME,error:Environment.Error," +
      "video:Environment.Variables.VIDEO_UPLOADS_PER_DAY,image:Environment.Variables.IMAGE_UPLOAD_MIB_PER_DAY}");
    if (!config || typeof config !== "object" || !("bucket" in config) || !config.bucket ||
        !("error" in config) || config.error !== null || !("video" in config) || !("image" in config)) {
      throw new Error(`Could not read upload settings for ${stackName}.`);
    }
    if (checkVideo) checkLimit("videoUploadsPerDay", config.video);
    if (checkImage) checkLimit("imageUploadMiBPerDay", config.image);
  }
  if (target.billingConfigured) return;

  // Check both ends of reconciliation in case a previous release was partial.
  for (const item of resources) {
    if (item.ResourceType !== "AWS::Lambda::Function" ||
        !/^(BillingHandler|StripeWebhookHandler)/.test(item.LogicalResourceId)) continue;
    const fn = item.PhysicalResourceId;
    if (!fn || typeof fn !== "string") throw new Error(`Missing billing function in ${stackName}.`);
    const config = read("lambda", "get-function-configuration", "--function-name", fn,
      "--query", "{mode:Environment.Variables.STRIPE_MODE,table:Environment.Variables.SUBSCRIPTIONS_TABLE_NAME,error:Environment.Error}");
    if (!config || typeof config !== "object" || !("table" in config) || !config.table ||
        !("mode" in config) || !("error" in config) || config.error) {
      throw new Error(`Could not read billing settings for ${stackName}.`);
    }
    if (config.mode !== null) {
      const mode = stackName.endsWith("-prod") ? "live" : "test";
      throw new Error(
        `${stackName} already uses Stripe. Redeploy with -c stripe=${mode} to preserve paid access, webhook processing and portal links. ` +
        "Disabling the API would leave Stripe renewals running."
      );
    }
  }
}
