import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/status.mjs", import.meta.url));

test("manual status checks API, video completions and queue counts without consuming jobs", t => {
  const dir = mkdtempSync(join(tmpdir(), "status-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "aws"), `#!${process.execPath}
    const [service, operation, ...args] = process.argv.slice(2);
    const flag = key => args[args.indexOf(key) + 1];
    const simulate = process.env.SCENARIO;
    if (service === "cloudformation" && operation === "list-stack-resources" &&
        flag("--stack-name") === "DigitalContentApp-dev") {
      const types = {
        HttpApi: "AWS::ApiGatewayV2::Api",
        CompletePostVideoProcessingHandler: "AWS::Lambda::Function",
        MediaConvertPostVideoCompletionRule: "AWS::Events::Rule"
      };
      const names = [...Object.keys(types), "PostProcessingQueueDLQ", "PostProcessingQueue",
        "ProfilePictureProcessingQueueDLQ", "ProfilePictureProcessingQueue"];
      if (simulate !== "legacy") names.push("VideoCompletionDLQ");
      console.log(JSON.stringify({StackResourceSummaries: names.map(id => ({
        ResourceType: types[id] ?? "AWS::SQS::Queue",
        LogicalResourceId: id + "12345ABC", PhysicalResourceId: id
      }))}));
    } else if (service === "cloudwatch" && operation === "get-metric-statistics" &&
        flag("--namespace") === "AWS/ApiGateway" && flag("--dimensions") === "Name=ApiId,Value=HttpApi") {
      const values = {
        Count: [{ SampleCount: 2 }, { SampleCount: 1 }],
        "5xx": [{ Sum: simulate === "errors" ? 1 : 0 }],
        "4xx": [],
        Latency: [{ ExtendedStatistics: { p95: 100 } }, { ExtendedStatistics: { p95: 14 } }]
      };
      console.log(JSON.stringify({Datapoints: values[flag("--metric-name")]}));
    } else if (service === "cloudwatch" && operation === "get-metric-statistics" &&
        flag("--statistics") === "Sum" && flag("--period") === "60") {
      const lambda = flag("--namespace") === "AWS/Lambda" &&
        flag("--dimensions") === "Name=FunctionName,Value=CompletePostVideoProcessingHandler";
      const events = flag("--namespace") === "AWS/Events" &&
        flag("--dimensions") === "Name=RuleName,Value=MediaConvertPostVideoCompletionRule";
      const name = flag("--metric-name");
      if (!(lambda && ["Errors", "Throttles", "DestinationDeliveryFailures"].includes(name)) &&
          !(events && ["FailedInvocations", "InvocationsFailedToBeSentToDlq"].includes(name))) process.exit(1);
      console.log(JSON.stringify({Datapoints: simulate === "capture" ? [{Sum: 1}, {Sum: 2}] : []}));
    } else if (service === "sqs" && operation === "get-queue-attributes") {
      const queue = flag("--queue-url");
      console.log(JSON.stringify({Attributes: {
        ApproximateNumberOfMessages: simulate === "backlog" && queue === "PostProcessingQueueDLQ" ? "1" : "0",
        ApproximateNumberOfMessagesNotVisible: simulate === "completion" && queue === "VideoCompletionDLQ" ? "1" : "0"
      }}));
    } else process.exit(1);
  `, { mode: 0o755 });
  const run = scenario => spawnSync(process.execPath, [script, "dev"], {
    env: { PATH: dir, SCENARIO: scenario }, encoding: "utf8"
  });
  const healthy = run("healthy");
  assert.equal(healthy.status, 0, healthy.stderr);
  const { api, videoCompletion, queues } = JSON.parse(healthy.stdout);
  assert.equal(api.requests, 3);
  assert.equal(api.clientErrors, null);
  assert.equal(api.worstMinuteP95Ms, 100);
  assert.equal(Object.keys(queues).length, 5);
  assert.deepEqual(queues.VideoCompletionDLQ, { waiting: 0, inFlight: 0 });
  assert.ok(Object.values(videoCompletion).every(count => count === null));
  assert.equal(run("errors").status, 2);
  assert.equal(run("backlog").status, 2);
  assert.equal(run("completion").status, 2);
  const capture = run("capture");
  assert.equal(capture.status, 2, capture.stderr);
  assert.deepEqual(JSON.parse(capture.stdout).videoCompletion, {
    deliveryFailures: 3, deliveryCaptureFailures: 3, handlerErrors: 3, handlerThrottles: 3,
    handlerCaptureFailures: 3
  });
  const legacy = run("legacy");
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.equal(JSON.parse(legacy.stdout).queues.VideoCompletionDLQ, null);
});
