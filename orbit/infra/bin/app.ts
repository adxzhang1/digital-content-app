#!/usr/bin/env node
import * as cdk from "aws-cdk-lib";
import { ApplicationStack } from "../lib/application-stack.js";
import { checkDeployment, resolveUploadLimits } from "../scripts/check-deployment.js";

const app = new cdk.App();
const stage = app.node.tryGetContext("stage") ?? "dev";
if (stage !== "dev" && stage !== "prod") {
  throw new Error("Expected -c stage=dev or -c stage=prod.");
}
const stripeMode = app.node.tryGetContext("stripe");
if (stripeMode !== undefined && stripeMode !== "test" && stripeMode !== "live") {
  throw new Error("Expected -c stripe=test, -c stripe=live or no Stripe configuration.");
}
if (stripeMode && stripeMode !== (stage === "dev" ? "test" : "live")) {
  throw new Error("Use Stripe test mode in dev, live mode in prod, or leave billing disabled.");
}
const uploads = resolveUploadLimits({
  videoUploadsPerDay: app.node.tryGetContext("videoUploadsPerDay"),
  imageUploadMiBPerDay: app.node.tryGetContext("imageUploadMiBPerDay")
});

const stackName = `DigitalContentApp-${stage}`;
const recipient = app.node.tryGetContext("budgetEmail");
const amount = Number(app.node.tryGetContext("budgetUsd") ?? 10);
const budgetConfigured = recipient !== undefined || app.node.tryGetContext("budgetUsd") !== undefined;
if (budgetConfigured && (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(recipient) || !Number.isFinite(amount) || amount <= 0)) {
  throw new Error("Specify a valid budgetEmail and positive budgetUsd for AWS Budgets.");
}
const deployProfile = process.env.DIGITAL_CONTENT_DEPLOY_PROFILE;
if (deployProfile !== undefined) {
  checkDeployment({
    stackName,
    budgetConfigured,
    billingConfigured: stripeMode !== undefined,
    uploads,
    profile: deployProfile,
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION
  });
}

const stack = new ApplicationStack(app, stackName, {
  stage,
  stripeMode,
  videoUploadsPerDay: uploads.videoUploadsPerDay,
  imageUploadMiBPerDay: uploads.imageUploadMiBPerDay,
  terminationProtection: stage === "prod",
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION
  }
});
if (stage === "prod" && !stripeMode) {
  cdk.Annotations.of(stack).addWarning(
    "Stripe is disabled. Existing Stripe subscriptions would keep billing without access or portal links. " +
    "Pass -c stripe=live on every deployment of a paying site."
  );
}

// Account-wide spend alerts also include data transfer and service costs that
// may be absent from per-resource cost allocation tags.
if (budgetConfigured) {
  new cdk.aws_budgets.CfnBudget(stack, "MonthlyAccountBudget", {
    budget: {
      budgetType: "COST",
      timeUnit: "MONTHLY",
      budgetLimit: { amount, unit: "USD" }
    },
    notificationsWithSubscribers: [50, 80, 100].map(threshold => ({
      notification: {
        notificationType: "ACTUAL",
        comparisonOperator: "GREATER_THAN",
        thresholdType: "PERCENTAGE",
        threshold
      },
      subscribers: [{ subscriptionType: "EMAIL", address: recipient }]
    }))
  });
}
