import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/status.mjs", import.meta.url));

test("manual status reads standard API metrics and queue counts without consuming jobs", t => {
  const dir = mkdtempSync(join(tmpdir(), "status-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "aws"), `#!${process.execPath}
    const [service, operation, ...args] = process.argv.slice(2);
    const flag = key => args[args.indexOf(key) + 1];
    const simulate = process.env.SCENARIO;
    if (service === "cloudformation" && operation === "list-stack-resources" &&
        flag("--stack-name") === "DigitalContentApp-dev") {
      const names = ["PostProcessingQueueDLQ", "PostProcessingQueue",
        "ProfilePictureProcessingQueueDLQ", "ProfilePictureProcessingQueue", "HttpApi"];
      console.log(JSON.stringify({StackResourceSummaries: names.map(id => ({
        ResourceType: id === "HttpApi" ? "AWS::ApiGatewayV2::Api" : "AWS::SQS::Queue",
        LogicalResourceId: id + "12345ABC", PhysicalResourceId: id
      }))}));
    } else if (service === "cloudwatch" && operation === "get-metric-statistics" &&
        flag("--dimensions") === "Name=ApiId,Value=HttpApi") {
      const values = {
        Count: [{ SampleCount: 2 }, { SampleCount: 1 }],
        "5xx": [{ Sum: simulate === "errors" ? 1 : 0 }],
        "4xx": [],
        Latency: [{ ExtendedStatistics: { p95: 100 } }, { ExtendedStatistics: { p95: 14 } }]
      };
      console.log(JSON.stringify({Datapoints: values[flag("--metric-name")]}));
    } else if (service === "sqs" && operation === "get-queue-attributes") {
      console.log(JSON.stringify({Attributes: {
        ApproximateNumberOfMessages: simulate === "backlog" && flag("--queue-url").endsWith("DLQ") ? "1" : "0",
        ApproximateNumberOfMessagesNotVisible: "0"
      }}));
    } else process.exit(1);
  `, { mode: 0o755 });
  const run = scenario => spawnSync(process.execPath, [script, "dev"], {
    env: { PATH: dir, SCENARIO: scenario }, encoding: "utf8"
  });
  const healthy = run("healthy");
  assert.equal(healthy.status, 0, healthy.stderr);
  const { api, queues } = JSON.parse(healthy.stdout);
  assert.equal(api.requests, 3);
  assert.equal(api.clientErrors, null);
  assert.equal(api.worstMinuteP95Ms, 100);
  assert.equal(Object.keys(queues).length, 4);
  assert.equal(run("errors").status, 2);
  assert.equal(run("backlog").status, 2);
});
