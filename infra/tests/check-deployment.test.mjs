import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkDeployment, resolveUploadLimits } from "../scripts/check-deployment.ts";

const dev = {
  account: "123456789012", region: "us-west-2",
  profile: "", stackName: "DigitalContentApp-dev",
  billingConfigured: false, budgetConfigured: false, uploads: resolveUploadLimits({})
};
const prod = { ...dev, profile: "publisher", stackName: "DigitalContentApp-prod" };
const success = value => ({ status: 0, stdout: JSON.stringify(value) });
const disabled = { table: "memberships", mode: null, error: null };
const functions = [
  ["GetFeedHandler", "feed"], ["BillingHandler", "billing"], ["StripeWebhookHandler", "webhook"]
].map(([name, PhysicalResourceId]) => ({
  ResourceType: "AWS::Lambda::Function", LogicalResourceId: name + "011ABC23", PhysicalResourceId
}));
const budget = { ResourceType: "AWS::Budgets::Budget", LogicalResourceId: "MonthlyAccountBudget" };
const uploadFunctions = ["CreatePostUploadHandler", "CreateProfilePictureUploadHandler"].map(
  (name, index) => ({
    ResourceType: "AWS::Lambda::Function", LogicalResourceId: name + "011ABC23",
    PhysicalResourceId: index === 0 ? "post" : "picture"
  })
);
const uploadStack = {
  stack: success([...functions, ...uploadFunctions]),
  post: { bucket: "media", error: null, video: "20", image: "1024" },
  picture: { bucket: "media", error: null, video: null, image: "1024" }
};

function mockAws(target, settings = {}, calls = []) {
  return args => {
    calls.push(args);
    assert.equal(args[args.indexOf("--region") + 1], target.region);
    if (target.profile) assert.equal(args[args.indexOf("--profile") + 1], target.profile);
    else assert.ok(!args.includes("--profile"));
    switch (args[1]) {
      case "get-caller-identity": return success(target.account);
      case "list-stack-resources":
        assert.equal(args[args.indexOf("--stack-name") + 1], target.stackName);
        assert.equal(args[args.indexOf("--query") + 1], "StackResourceSummaries");
        return settings.stack ?? success(functions);
      case "get-function-configuration":
        return success(settings[args[args.indexOf("--function-name") + 1]] ?? disabled);
      default: assert.fail("Unexpected AWS command");
    }
  };
}

test("billing-disabled deployment checks both functions using the CDK region and credentials", () => {
  const calls = [];
  checkDeployment(dev, mockAws(dev, {}, calls));
  assert.deepEqual(calls.map(args => args[1]), [
    "get-caller-identity", "list-stack-resources",
    "get-function-configuration", "get-function-configuration"
  ]);
});

test("a missing Stripe mode cannot disable paid access or a partially enabled webhook", () => {
  for (const [target, mode] of [[prod, "live"], [dev, "test"]]) {
    for (const key of ["billing", "webhook"]) {
      const run = mockAws(target, { [key]: { ...disabled, mode } });
      assert.throws(() => checkDeployment(target, run), new RegExp(`stripe=${mode}`));
    }
  }
});

test("first releases and legacy stacks without billing functions are safe", () => {
  const missing = {
    status: 1, stderr: "ValidationError: Stack with id DigitalContentApp-prod does not exist"
  };
  checkDeployment(prod, mockAws(prod, { stack: missing }));
  checkDeployment(dev, mockAws(dev, { stack: success([]) }));
});

test("omitting budget flags cannot remove existing alerts, even with Stripe enabled", () => {
  const stack = success([...functions, budget]);
  for (const billingConfigured of [false, true]) {
    const target = { ...prod, billingConfigured };
    assert.throws(() => checkDeployment(target, mockAws(target, { stack })), /budgetEmail.+budgetUsd/);
    checkDeployment({ ...target, budgetConfigured: true }, mockAws(target, { stack }));
  }
  const target = { ...dev, billingConfigured: true };
  const calls = [];
  checkDeployment(target, mockAws(target, {}, calls));
  assert.deepEqual(calls.map(args => args[1]), ["get-caller-identity", "list-stack-resources"]);
  const uploads = resolveUploadLimits({ videoUploadsPerDay: "20", imageUploadMiBPerDay: "1024" });
  checkDeployment({ ...target, budgetConfigured: true, uploads }, () => assert.fail("Unnecessary lookup"));
  assert.throws(() => checkDeployment({ ...prod, budgetConfigured: true },
    mockAws(prod, { stack, webhook: { ...disabled, mode: "live" } })), /stripe=live/);
});

test("upload defaults, lower limits and legacy variables allow ordinary releases", () => {
  assert.deepEqual(dev.uploads, {
    videoConfigured: false, imageConfigured: false, videoUploadsPerDay: 20, imageUploadMiBPerDay: 1024
  });
  const calls = [];
  checkDeployment(dev, mockAws(dev, uploadStack, calls));
  const reads = calls.filter(args => args[1] === "get-function-configuration");
  assert.deepEqual(reads.map(args => args[args.indexOf("--function-name") + 1]).sort(),
    ["billing", "picture", "post", "webhook"]);
  for (const args of reads.filter(args => args.includes("picture") || args.includes("post"))) {
    const query = args[args.indexOf("--query") + 1];
    assert.match(query, /video:Environment\.Variables\.VIDEO_UPLOADS_PER_DAY/);
    assert.match(query, /image:Environment\.Variables\.IMAGE_UPLOAD_MIB_PER_DAY/);
  }
  for (const [video, image] of [[null, null], ["30", "2048"]]) {
    checkDeployment(prod, mockAws(prod, {
      ...uploadStack, post: { ...uploadStack.post, video, image }, picture: { ...uploadStack.picture, image }
    }));
  }
});

test("omission cannot raise a lower or disabled grant limit, including with billing and budget configured", () => {
  for (const target of [dev, { ...prod, billingConfigured: true, budgetConfigured: true }]) {
    for (const [fn, field, key] of [
      ["post", "video", "videoUploadsPerDay"],
      ["post", "image", "imageUploadMiBPerDay"],
      ["picture", "image", "imageUploadMiBPerDay"]
    ]) {
      for (const current of ["0", "3"]) {
        const settings = { ...uploadStack, [fn]: { ...uploadStack[fn], [field]: current } };
        const run = mockAws(target, settings);
        assert.throws(() => checkDeployment(target, run), new RegExp(`-c ${key}=${current}`));
        for (const value of [current, dev.uploads[key], "4"]) {
          checkDeployment({ ...target, uploads: resolveUploadLimits({ [key]: value }) }, run);
        }
      }
    }
  }
});

test("explicit caps opt in independently without suppressing other safeguards", () => {
  const settings = {
    ...uploadStack, post: { ...uploadStack.post, video: "0" }, picture: { ...uploadStack.picture, image: "2" }
  };
  const run = mockAws(dev, settings);
  const video = { videoUploadsPerDay: 0 };
  const image = { imageUploadMiBPerDay: "1024" };
  assert.throws(() => checkDeployment({ ...dev, uploads: resolveUploadLimits(video) }, run), /imageUploadMiBPerDay=2/);
  assert.throws(() => checkDeployment({ ...dev, uploads: resolveUploadLimits(image) }, run), /videoUploadsPerDay=0/);
  const target = { ...dev, uploads: resolveUploadLimits({ ...video, ...image }) };
  assert.equal(target.uploads.videoUploadsPerDay, 0);
  checkDeployment(target, run);
  assert.throws(() => checkDeployment(target, mockAws(target, {
    ...settings, billing: { ...disabled, mode: "test" }
  })), /stripe=test/);
  assert.throws(() => checkDeployment(target, mockAws(target, {
    stack: success([...functions, ...uploadFunctions, budget])
  })), /budgetEmail/);
});

test("invalid caps or unreadable upload settings stop deployment", () => {
  for (const value of ["", " ", "-1", true, null, "1.5", "invalid", Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => resolveUploadLimits({ videoUploadsPerDay: value }), /videoUploadsPerDay/);
  }
  assert.throws(() => resolveUploadLimits({ imageUploadMiBPerDay: 2 ** 31 + 1 }), /imageUploadMiBPerDay/);
  for (const config of [
    {}, { bucket: null }, { error: { ErrorCode: "KMSAccessDenied" } }, { video: undefined },
    { video: "no" }, { image: 0 }, { image: "-1" }, { image: "2147483649" }
  ]) {
    const post = Object.keys(config).length ? { ...uploadStack.post, ...config } : config;
    assert.throws(() => checkDeployment(dev, mockAws(dev, { ...uploadStack, post })),
      /Could not read|videoUploadsPerDay|imageUploadMiBPerDay/);
  }
  const run = mockAws(prod, uploadStack);
  assert.throws(() => checkDeployment(prod, args => args.includes("picture")
    ? { status: 1, stderr: "AccessDenied" } : run(args)), /Could not verify/);
  const stack = success([{ ...uploadFunctions[0], PhysicalResourceId: undefined }]);
  assert.throws(() => checkDeployment(dev, mockAws(dev, { stack })), /Missing upload function/);
});

test("ambiguous targets, unreadable function settings and AWS errors stop deployment", () => {
  assert.throws(() => checkDeployment({ ...dev, region: undefined }, mockAws(dev)), /resolve/);
  assert.throws(() => checkDeployment({ ...dev, account: undefined }, mockAws(dev)), /resolve/);
  assert.throws(() => checkDeployment(dev, () => success("000000000000")), /accounts differ/);
  assert.throws(() => checkDeployment(dev, mockAws(dev, { stack: success([{}]) })), /Could not identify/);
  for (const stderr of ["AccessDeniedException", "ValidationError: Other stack does not exist"]) {
    assert.throws(() => checkDeployment(dev,
      mockAws(dev, { stack: { status: 1, stderr } })), /Could not verify/);
  }
  for (const billing of [{}, { ...disabled, error: { ErrorCode: "KMSAccessDenied" } }]) {
    assert.throws(() => checkDeployment(dev, mockAws(dev, { billing })), /Could not read/);
  }
});

test("npm CDK wrapper preserves arguments and profiles without enabling checks for diff or synth", t => {
  const dir = mkdtempSync(join(tmpdir(), "mock-cdk-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "cdk"), `#!${process.execPath}
    console.log(JSON.stringify({
      args: process.argv.slice(2),
      profile: process.env.DIGITAL_CONTENT_DEPLOY_PROFILE ?? null
    }));
  `, { mode: 0o755 });
  const wrapper = fileURLToPath(new URL("../scripts/cdk.mjs", import.meta.url));
  for (const [args, profile] of [
    [["deploy", "--outputs-file", "my outputs.json"], ""],
    [["deploy", "-c", "stage=prod", "--profile", "team"], "team"],
    [["--profile=ops", "deploy", "--require-approval", "never"], "ops"],
    [["--profile", "deploy", "diff"], null],
    [["synth", "-c", "stage=dev"], null]
  ]) {
    const result = spawnSync(process.execPath, [wrapper, ...args], {
      encoding: "utf8", env: { PATH: dir }
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { args, profile });
  }
});
