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

test("application handlers and the media layer use Node.js 26", () => {
  const handlers = resources("AWS::Lambda::Function").filter(
    fn => !fn.Metadata?.["aws:cdk:path"]?.includes("CustomResourceProvider")
  );
  assert.ok(handlers.length > 0);
  for (const fn of handlers) assert.equal(fn.Properties.Runtime, "nodejs26.x");
  assert.deepEqual(resource("MediaLayer").Properties.CompatibleRuntimes, ["nodejs26.x"]);
});

test("the deployed router maps dynamic pages and Next router payloads without redirecting", () => {
  const code = resource("WebRouter").Properties.FunctionCode;
  const handler = runInNewContext(`${code}\nhandler`);
  for (const [uri, expected] of [
    ["/", "/index.html"],
    ["/help/", "/help/index.html"],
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
    "GET /creators/search", "GET /discover", "GET /health", "GET /profiles/{username}",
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

test("personal routes require Firebase and only the directory is publicly searchable", () => {
  const routes = new Map(resources("AWS::ApiGatewayV2::Route")
    .map(({ Properties: route }) => [route.RouteKey, route]));
  for (const key of [
    "GET /me/activity", "PUT /me/activity/read", "GET /me/insights",
    "GET /me/orbits", "PUT /me/orbits/{orbitId}", "DELETE /me/orbits/{orbitId}"
  ]) assert.equal(routes.get(key)?.AuthorizationType, "CUSTOM", key);
  const search = resource("HttpApi/DefaultStage").Properties.RouteSettings["GET /creators/search"];
  assert.equal(search.ThrottlingRateLimit, 10);
  assert.equal(search.ThrottlingBurstLimit, 20);
  assert.ok(!search.DetailedMetricsEnabled);

  for (const [name, tables] of [
    ["SearchCreators", ["PROFILES"]],
    ["Activity", ["POSTS", "PROFILES", "SUBSCRIPTIONS"]],
    ["GetInsights", ["POSTS", "PROFILES"]],
    ["Orbits", ["PROFILES", "USERS"]]
  ]) {
    const env = resource(name + "Handler").Properties.Environment.Variables;
    assert.ok(env.MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME);
    assert.deepEqual(Object.keys(env).filter(k => k.endsWith("_TABLE_NAME")).sort(),
      tables.map(k => k + "_TABLE_NAME"), name);
  }
  const follow = resource("UpdateProfileSubscriptionHandler").Properties.Environment.Variables;
  assert.ok(follow.POSTS_TABLE_NAME);
  const activity = resource("ActivityHandler/ServiceRole/DefaultPolicy");
  assert.match(JSON.stringify(activity.Properties), /dynamodb:ConditionCheckItem/);
});

test("private identity partitions cannot be read or changed by collection routes", () => {
  for (const handler of ["GetFeed", "Orbits"]) {
    const policy = resource(handler + "Handler/ServiceRole/DefaultPolicy").Properties.PolicyDocument;
    const grants = policy.Statement.filter(item => JSON.stringify(item.Resource).includes("UsersTable"));
    assert.equal(grants.length, 1);
    const [grant] = grants;
    assert.deepEqual(grant.Condition["ForAllValues:StringLike"]["dynamodb:LeadingKeys"], ["ORBITS#*"]);
    assert.equal(grant.Condition.Null["dynamodb:LeadingKeys"], "false");
    if (handler === "GetFeed") assert.equal(grant.Action, "dynamodb:GetItem");
    else assert.deepEqual(grant.Action, [
      "dynamodb:GetItem", "dynamodb:Query", "dynamodb:PutItem", "dynamodb:DeleteItem"
    ]);
  }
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

test("media playback credentials stay out of access logs and old logs expire in place", () => {
  const config = resource("MediaDistribution").Properties.DistributionConfig;
  assert.equal(config.Logging, undefined);
  const bucket = resource("CloudFrontLogsBucket");
  assert.deepEqual(bucket.Properties.LifecycleConfiguration.Rules, [
    { ExpirationInDays: 7, Status: "Enabled" }
  ]);
  assert.ok(resources("Custom::S3AutoDeleteObjects").some(item =>
    template.Resources[item.Properties.BucketName.Ref] === bucket));
});

test("feed uses an on-demand sparse index and handlers have no table scan permission", () => {
  for (const table of resources("AWS::DynamoDB::Table")) {
    assert.equal(table.Properties.BillingMode, "PAY_PER_REQUEST");
  }
  const posts = resource("PostsTable").Properties;
  assert.equal(posts.TimeToLiveSpecification.AttributeName, "expiresAt");
  assert.deepEqual(resource("ProfilesTable").Properties.TimeToLiveSpecification, {
    AttributeName: "uploadExpiresAt", Enabled: true
  });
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
  for (const fn of ["CreatePostUploadHandler", "CreateProfilePictureUploadHandler"]) {
    assert.equal(resource(fn).Properties.Environment.Variables.IMAGE_UPLOAD_MIB_PER_DAY, "1024");
  }
  const cleanup = resource("ProcessPostMediaHandler/ServiceRole/DefaultPolicy").Properties.PolicyDocument;
  const outputGrants = cleanup.Statement.filter(item => JSON.stringify(item.Action).includes("s3:DeleteObject") &&
    JSON.stringify(item.Resource).includes("posts/processed/"));
  assert.equal(outputGrants.length, 1);
  assert.match(JSON.stringify(outputGrants[0].Resource), /posts\/processed\/images-v2\/\*/);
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

test("video completion failures are isolated from paid processing with send-only access", () => {
  const queue = resource("VideoCompletionDLQ");
  assert.equal(queue.DeletionPolicy, "Retain");
  assert.equal(queue.UpdateReplacePolicy, "Retain");
  assert.equal(queue.Properties.SqsManagedSseEnabled, true);
  assert.equal(queue.Properties.MessageRetentionPeriod, 14 * 86400);
  assert.equal(queue.Properties.RedrivePolicy, undefined);
  assert.deepEqual(queue.Properties.RedriveAllowPolicy, { redrivePermission: "denyAll" });

  const rule = resource("MediaConvertPostVideoCompletionRule");
  const detail = rule.Properties.EventPattern.detail;
  assert.deepEqual(detail.status.sort(), ["CANCELED", "COMPLETE", "ERROR"]);
  assert.deepEqual(detail.userMetadata.postId, [{ exists: true }]);
  assert.deepEqual(detail.userMetadata.bucket, [
    resource("CompletePostVideoProcessingHandler").Properties.Environment.Variables.MEDIA_BUCKET_NAME,
    { exists: false }
  ]);
  const [target] = rule.Properties.Targets;
  assert.equal(rule.Properties.Targets.length, 1);
  const handlerId = target.Arn["Fn::GetAtt"][0];
  assert.equal(template.Resources[handlerId], resource("CompletePostVideoProcessingHandler"));
  const arn = target.DeadLetterConfig.Arn;
  const queueId = arn["Fn::GetAtt"][0];
  assert.equal(template.Resources[queueId], queue);
  const config = resource("CompletePostVideoProcessingHandler/EventInvokeConfig").Properties;
  assert.equal(config.FunctionName.Ref, handlerId);
  assert.equal(config.Qualifier, "$LATEST");
  assert.equal(config.MaximumRetryAttempts, 2);
  assert.deepEqual(config.DestinationConfig, { OnFailure: { Destination: arn } });
  assert.ok(!JSON.stringify(resources("AWS::Lambda::EventSourceMapping")).includes(queueId));
  assert.ok(!JSON.stringify(resources("AWS::SQS::Queue").map(q => q.Properties.RedrivePolicy)).includes(queueId));

  const { Statement } = resource("VideoCompletionDLQ/Policy").Properties.PolicyDocument;
  assert.ok(Statement.some(item => item.Effect === "Deny" && item.Condition.Bool?.["aws:SecureTransport"] === "false"));
  const grants = Statement.filter(item => item.Effect === "Allow");
  assert.equal(grants.length, 1);
  assert.deepEqual(grants[0].Principal, { Service: "events.amazonaws.com" });
  assert.equal(grants[0].Action, "sqs:SendMessage");
  assert.deepEqual(grants[0].Resource, arn);
  const source = grants[0].Condition.ArnEquals["aws:SourceArn"];
  assert.equal(template.Resources[source["Fn::GetAtt"][0]], rule);

  const role = resource("CompletePostVideoProcessingHandler/ServiceRole/DefaultPolicy");
  const queueGrants = resources("AWS::IAM::Policy").filter(item =>
    JSON.stringify(item.Properties.PolicyDocument).includes(queueId));
  assert.deepEqual(queueGrants, [role]);
  const actions = role.Properties.PolicyDocument.Statement;
  assert.deepEqual(actions.filter(item => JSON.stringify(item.Action).includes("sqs:")),
    [{ Action: "sqs:SendMessage", Effect: "Allow", Resource: arn }]);
  assert.doesNotMatch(JSON.stringify(actions), /mediaconvert:|dynamodb:(Delete|Put|Query|BatchGet)/);
});

test("media handoff deploys the ticket-aware workers before the producers", () => {
  for (const [sender, worker] of [
    ["FinalizePost", "ProcessPostMedia"], ["CompleteProfilePictureUpload", "ProcessProfilePicture"]
  ]) {
    const target = resource(worker + "Handler");
    const id = Object.keys(template.Resources).find(key => template.Resources[key] === target);
    assert.ok(resource(sender + "Handler").DependsOn?.includes(id), sender);
  }
});

test("creator status checks grant just the profile operations each handler needs", () => {
  for (const [name, accesses] of [
    ["CreatePostUpload", ["ConditionCheckItem"]],
    ["FinalizePost", ["GetItem"]],
    ["DeletePost", ["ConditionCheckItem", "GetItem"]],
    ["GetInsights", ["GetItem"]],
    ["ProcessPostMedia", ["ConditionCheckItem", "GetItem"]],
    ["CompletePostVideoProcessing", ["ConditionCheckItem"]],
    ["CompleteProfilePictureUpload", ["GetItem", "UpdateItem"]]
  ]) {
    const env = resource(name + "Handler").Properties.Environment.Variables;
    assert.ok(env.PROFILES_TABLE_NAME, name);
    const { Statement } = resource(name + "Handler/ServiceRole/DefaultPolicy").Properties.PolicyDocument;
    const actions = Statement.filter(item => JSON.stringify(item.Resource).includes("ProfilesTable"))
      .flatMap(item => item.Action);
    assert.deepEqual(actions.sort(), accesses.map(op => "dynamodb:" + op), name);
  }
});

test("post purging can replace metadata and remove files without reading media or canceling jobs", () => {
  const { Statement } = resource("DeletePostHandler/ServiceRole/DefaultPolicy").Properties.PolicyDocument;
  const actions = Statement.filter(item => JSON.stringify(item.Resource).includes("PostsTable"))
    .flatMap(item => item.Action);
  assert.deepEqual(actions.sort(), ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem"]);
  assert.doesNotMatch(JSON.stringify(Statement), /mediaconvert:|s3:Get|dynamodb:DeleteItem/);
  assert.deepEqual(Statement.find(item => item.Action === "s3:ListBucket").Condition,
    { StringLike: { "s3:prefix": "posts/processed/*/hls/*" } });
  assert.match(JSON.stringify(Statement.find(item => item.Action === "s3:DeleteObject").Resource), /posts\/\*/);
});

test("social writes can check actor and target state in the same transaction", () => {
  for (const [name, tables] of [
    ["LikePost", ["ProfilesTable"]],
    ["Activity", ["PostsTable"]],
    ["Social", ["PostsTable", "ProfilesTable"]],
    ["UpdateProfileSubscription", ["ProfilesTable"]]
  ]) {
    const { Statement } = resource(name + "Handler/ServiceRole/DefaultPolicy").Properties.PolicyDocument;
    const grants = Statement.filter(item => [item.Action].flat().includes("dynamodb:ConditionCheckItem"))
      .flatMap(item => item.Resource);
    assert.equal(grants.length, tables.length, name);
    for (const table of tables) {
      assert.ok(grants.some(arn => arn["Fn::GetAtt"]?.[0]?.startsWith(table)), table);
    }
  }
  const report = resources("AWS::ApiGatewayV2::Route")
    .find(({ Properties }) => Properties.RouteKey === "POST /posts/{postId}/comments/{commentId}/reports");
  assert.equal(report?.Properties.AuthorizationType, "CUSTOM");
});

test("private support data is isolated from social handlers and its operator index", () => {
  const support = resource("SupportTable").Properties;
  assert.equal(support.TimeToLiveSpecification.AttributeName, "expiresAt");
  assert.deepEqual(support.GlobalSecondaryIndexes.map(index => [index.IndexName, index.Projection.ProjectionType]),
    [["OpenRequests", "KEYS_ONLY"]]);
  const env = resource("SupportHandler").Properties.Environment.Variables;
  assert.deepEqual(Object.keys(env).filter(key => key.endsWith("_TABLE_NAME")), ["SUPPORT_TABLE_NAME"]);
  const grants = resources("AWS::IAM::Policy").flatMap(policy => policy.Properties.PolicyDocument.Statement)
    .filter(statement => JSON.stringify(statement.Resource).includes("SupportTable"));
  assert.equal(grants.length, 1);
  const [grant] = grants;
  assert.doesNotMatch(JSON.stringify(grant.Resource), /index|\*/);
  assert.deepEqual(grant.Action.sort(), ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:Query"]);
  assert.deepEqual(grant.Condition["ForAllValues:StringLike"]["dynamodb:LeadingKeys"], ["USER#*"]);
  assert.equal(grant.Condition.Null["dynamodb:LeadingKeys"], "false");
  const routes = new Map(resources("AWS::ApiGatewayV2::Route")
    .map(({ Properties: route }) => [route.RouteKey, route]));
  for (const key of ["GET /me/support", "POST /me/support", "DELETE /me/support/{category}"]) {
    assert.equal(routes.get(key)?.AuthorizationType, "CUSTOM", key);
  }
  assert.equal(resource("HttpApi/DefaultStage").Properties.RouteSettings["POST /me/support"].ThrottlingRateLimit, 2);
});

test("only the four Firebase-authorized and throttled routes invoke moderation", () => {
  const stage = resource("HttpApi/DefaultStage");
  const handler = resource("ModerationHandler");
  const expected = [
    "GET /moderation/decisions", "GET /moderation/reports",
    "POST /moderation/decisions", "POST /moderation/review"
  ];
  const actual = [];
  for (const [id, item] of Object.entries(template.Resources)) {
    if (item.Type !== "AWS::ApiGatewayV2::Route") continue;
    const route = item.Properties;
    const integration = template.Resources[route.Target["Fn::Join"][1][1].Ref];
    const target = integration.Properties.IntegrationUri["Fn::GetAtt"][0];
    if (template.Resources[target] !== handler) continue;
    actual.push(route.RouteKey);
    assert.equal(route.AuthorizationType, "CUSTOM");
    assert.equal(template.Resources[route.AuthorizerId.Ref].Properties.Name, "FirebaseAuthorizer");
    assert.deepEqual(stage.Properties.RouteSettings[route.RouteKey], {
      ThrottlingRateLimit: 2, ThrottlingBurstLimit: 5
    });
    assert.ok(stage.DependsOn.includes(id));
  }
  assert.deepEqual(actual.sort(), expected);
});

test("moderation signs media and grants each transaction item only its own key ranges", () => {
  const handler = resource("ModerationHandler").Properties;
  const env = handler.Environment.Variables;
  assert.deepEqual(Object.keys(env).sort(), [
    "MEDIA_BASE_URL", "MEDIA_SIGNING_KEY_PAIR_ID", "MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME",
    "POSTS_TABLE_NAME", "PROFILES_TABLE_NAME", "USERS_TABLE_NAME"
  ]);
  for (const table of ["Users", "Profiles", "Posts"]) {
    const id = env[table.toUpperCase() + "_TABLE_NAME"].Ref;
    assert.equal(template.Resources[id], resource(table + "Table"));
  }
  assert.equal(env.MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME, "/digital-content/dev/media-signing-private-key");
  const role = handler.Role["Fn::GetAtt"][0];
  const roleProps = template.Resources[role].Properties;
  assert.equal(roleProps.ManagedPolicyArns.length, 1);
  assert.match(JSON.stringify(roleProps.ManagedPolicyArns), /AWSLambdaBasicExecutionRole/);
  assert.equal(roleProps.Policies, undefined);
  const grants = resources("AWS::IAM::Policy")
    .filter(policy => policy.Properties.Roles.some(item => item.Ref === role))
    .flatMap(policy => policy.Properties.PolicyDocument.Statement);
  const media = grants.filter(grant => [grant.Action].flat().includes("ssm:GetParameter"));
  assert.equal(media.length, 1);
  assert.equal(media[0].Effect, "Allow");
  assert.equal(Array.isArray(media[0].Resource), false);
  assert.doesNotMatch(JSON.stringify(media[0].Resource), /\*/);
  assert.match(JSON.stringify(media[0].Resource), /parameter\/digital-content\/dev\/media-signing-private-key/);
  assert.ok([media[0].Action].flat().every(action => /^ssm:(GetParameter(s|History)?|DescribeParameters)$/.test(action)));
  const expected = [
    ["USERS", "GetItem", ["FIREBASE_UID#*"]],
    ["USERS", "ConditionCheckItem", ["FIREBASE_UID#*"]],
    ["PROFILES", "GetItem", ["PROFILE#*"]],
    ["PROFILES", "ConditionCheckItem", ["PROFILE#*"]],
    ["POSTS", "GetItem", ["POST#*", "MODERATION#OPEN", "MODERATION#CLOSED"]],
    ["POSTS", "BatchGetItem", ["POST#*"]],
    ["POSTS", "Query", ["MODERATION#OPEN", "MODERATION#CLOSED"]],
    ["POSTS", "ConditionCheckItem", ["POST#*"]],
    ["POSTS", "DeleteItem", ["MODERATION#OPEN", "POST#*", "PROFILE#*"]],
    ["POSTS", "PutItem", ["MODERATION#CLOSED", "PROFILE#*"]],
    ["POSTS", "UpdateItem", ["POST#*", "MODERATION#CLOSED"]]
  ];
  assert.equal(grants.length, expected.length + media.length);
  for (const [table, operation, keys] of expected) {
    const id = env[table + "_TABLE_NAME"].Ref;
    const grant = grants.find(item => item.Action === "dynamodb:" + operation &&
      item.Resource["Fn::GetAtt"]?.[0] === id);
    assert.ok(grant, table + " " + operation);
    assert.equal(grant.Effect, "Allow");
    assert.deepEqual(grant.Resource, { "Fn::GetAtt": [id, "Arn"] });
    const write = ["PutItem", "UpdateItem", "DeleteItem"].includes(operation);
    assert.deepEqual(grant.Condition, {
      "ForAllValues:StringLike": { "dynamodb:LeadingKeys": keys },
      Null: { "dynamodb:LeadingKeys": "false" },
      ...(write ? { StringEquals: { "dynamodb:EnclosingOperation": "TransactWriteItems" } } : {}),
      ...(operation === "ConditionCheckItem" || write
        ? { StringEqualsIfExists: { "dynamodb:ReturnValues": "NONE" } } : {})
    });
    if (operation === "ConditionCheckItem") {
      assert.doesNotMatch(JSON.stringify(grant.Condition), /EnclosingOperation/,
        "IAM treats EnclosingOperation on ConditionCheckItem as an implicit deny");
    }
  }
});
