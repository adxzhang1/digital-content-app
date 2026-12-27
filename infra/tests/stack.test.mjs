import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const template = JSON.parse(readFileSync(
  new URL("../cdk.out/DigitalContentApp-dev.template.json", import.meta.url), "utf8"
));

function resources(type) {
  return Object.values(template.Resources).filter(resource => resource.Type === type);
}

function resource(name) {
  const result = Object.values(template.Resources).find(
    item => item.Metadata?.["aws:cdk:path"] === `DigitalContentApp-dev/${name}/Resource`
  );
  assert.ok(result, `Missing ${name}`);
  return result;
}

test("the deployed router maps dynamic pages and Next router payloads without redirecting", () => {
  const code = resource("WebRouter").Properties.FunctionCode;
  const handler = runInNewContext(`${code}\nhandler`);
  for (const [uri, expected] of [
    ["/", "/index.html"],
    ["/me/subscriptions", "/me/subscriptions/index.html"],
    ["/profiles/creator-01/", "/profiles/view/index.html"],
    ["/profiles/alex/index.txt", "/profiles/view/index.txt"],
    ["/profiles/alex/posts/post_abc-123", "/profiles/view/posts/view/index.html"],
    ["/profiles/alex/posts/post_abc-123/__next._tree.txt", "/profiles/view/posts/view/__next._tree.txt"],
    ["/_next/static/chunk.js", "/_next/static/chunk.js"],
    ["/profiles/avatar.webp", "/profiles/avatar.webp"],
    ["/assets/demo.video.mp4", "/assets/demo.video.mp4"]
  ]) {
    const request = { uri, querystring: { test: { value: "route" } } };
    const result = handler({ request });
    assert.equal(result.uri, expected);
    assert.equal(result.querystring.test.value, "route");
  }
});

test("only public read routes and the signed webhook bypass Firebase", () => {
  const routes = resources("AWS::ApiGatewayV2::Route").map(item => item.Properties);
  const allowed = [
    "GET /discover", "GET /health", "GET /profiles/{username}",
    "GET /public/profiles/{username}/posts",
    "GET /public/profiles/{username}/posts/{postId}",
    "POST /billing/webhook"
  ];
  assert.deepEqual(routes.filter(route => !route.AuthorizerId).map(route => route.RouteKey).sort(),
    allowed.sort());
  for (const route of routes.filter(route => !allowed.includes(route.RouteKey))) {
    assert.equal(route.AuthorizationType, "CUSTOM", route.RouteKey);
  }
  assert.ok(resource("HttpApi/DefaultStage").Properties.DefaultRouteSettings.ThrottlingRateLimit > 0);
});

test("tables and private media survive a dev stack update or removal", () => {
  for (const bucket of resources("AWS::S3::Bucket")) {
    assert.deepEqual(Object.values(bucket.Properties.PublicAccessBlockConfiguration),
      [true, true, true, true]);
  }
  const bucket = resource("MediaBucket");
  const cleanup = Object.values(template.Resources).find(item =>
    item.Metadata?.["aws:cdk:path"]?.endsWith("/MediaBucket/AutoDeleteObjectsCustomResource/Default")
  );
  for (const data of [bucket, cleanup, ...resources("AWS::DynamoDB::Table")]) {
    assert.equal(data.DeletionPolicy, "Retain");
    assert.equal(data.UpdateReplacePolicy, "Retain");
  }
  for (const rule of bucket.Properties.LifecycleConfiguration.Rules) {
    assert.ok(["posts/input-v2/", "posts/original-v2/", "profiles/original-v2/"].includes(rule.Prefix));
  }
  const config = resource("MediaDistribution").Properties.DistributionConfig;
  for (const behavior of [config.DefaultCacheBehavior, ...config.CacheBehaviors]) {
    assert.ok(behavior.TrustedKeyGroups.length > 0);
    assert.equal(behavior.ViewerProtocolPolicy, "redirect-to-https");
  }
});

test("feed uses an on-demand sparse index and handlers have no table scan permission", () => {
  for (const table of resources("AWS::DynamoDB::Table")) {
    assert.equal(table.Properties.BillingMode, "PAY_PER_REQUEST");
  }
  const posts = resource("PostsTable").Properties;
  assert.equal(posts.TimeToLiveSpecification.AttributeName, "expiresAt");
  const feed = posts.GlobalSecondaryIndexes.find(item => item.IndexName === "GSI2");
  assert.equal(feed.Projection.ProjectionType, "KEYS_ONLY");
  const policies = JSON.stringify(resources("AWS::IAM::Policy"));
  assert.doesNotMatch(policies, /dynamodb:(Scan|\*)/i);
  assert.match(policies, /dynamodb:ConditionCheckItem/);
  const feedPolicy = resource("GetFeedHandler/ServiceRole/DefaultPolicy");
  assert.match(JSON.stringify(feedPolicy.Properties), /\/index\/\*/);
});

test("default dev has no billing secret access, capped video uploads, and bounded queue retries", () => {
  assert.doesNotMatch(JSON.stringify(template), /stripe-config|STRIPE_MODE/);
  assert.equal(resource("CreatePostUploadHandler").Properties.Environment.Variables.VIDEO_UPLOADS_PER_DAY, "20");
  const queues = resources("AWS::SQS::Queue").filter(item => item.Properties.RedrivePolicy);
  assert.equal(queues.length, 2);
  for (const { Properties } of queues) {
    assert.equal(Properties.RedrivePolicy.maxReceiveCount, 5);
    assert.ok(Properties.VisibilityTimeout >= 1800);
  }
  for (const { Properties } of resources("AWS::Lambda::EventSourceMapping")) {
    assert.deepEqual(Properties.FunctionResponseTypes, ["ReportBatchItemFailures"]);
  }
  assert.ok(Object.keys(template.Resources).length < 500);
});
