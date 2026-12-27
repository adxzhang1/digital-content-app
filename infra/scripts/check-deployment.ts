import { spawnSync } from "node:child_process";

interface Target {
  stackName: string;
  profile: string;
  account?: string;
  region?: string;
  budgetConfigured: boolean;
  billingConfigured: boolean;
}

function runAws(args: string[]) {
  return spawnSync("aws", args, { encoding: "utf8", timeout: 30_000 });
}

/** Check optional services that might otherwise be removed. Never read SSM values. */
export function checkDeployment(target: Target, run = runAws) {
  if (target.budgetConfigured && target.billingConfigured) return;
  const { stackName, profile, account, region } = target;
  if (!account || !region) {
    throw new Error("CDK must resolve an AWS account and region to check billing and budget alerts.");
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
    throw new Error(`Could not identify billing functions or budget alerts for ${stackName}.`);
  }
  if (!target.budgetConfigured && resources.some(item => item.ResourceType === "AWS::Budgets::Budget")) {
    throw new Error(
      `${stackName} already has a budget. Include -c budgetEmail=... and -c budgetUsd=... to preserve its alerts.`
    );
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
