import { execFileSync } from "node:child_process";

const [stage, ...extra] = process.argv.slice(2);
if (!["dev", "prod"].includes(stage) || extra.length) {
  throw new Error("Usage: npm run status -- dev | prod");
}

// Operator-triggered snapshot only. Use default metrics and bounded reads.
function read(...args) {
  return JSON.parse(execFileSync("aws", [...args, "--output", "json", "--no-cli-pager"], {
    encoding: "utf8", timeout: 30_000
  }));
}

const stack = `DigitalContentApp-${stage}`;
const { StackResourceSummaries: resources } = read(
  "cloudformation", "list-stack-resources", "--stack-name", stack,
  "--max-items", "500"
);
function physicalId(type, name) {
  const match = resources.find(item =>
    item.ResourceType === type && new RegExp(`^${name}[A-F0-9]{8}$`).test(item.LogicalResourceId)
  );
  if (!match?.PhysicalResourceId) throw new Error(`Missing ${name} in ${stack}.`);
  return match.PhysicalResourceId;
}

const apiId = physicalId("AWS::ApiGatewayV2::Api", "HttpApi");
const end = Math.floor(Date.now() / 60_000) * 60_000;
const startTime = new Date(end - 15 * 60_000).toISOString();
const endTime = new Date(end).toISOString();
function metric(name, statistic) {
  const percentile = statistic === "p95";
  const { Datapoints } = read(
    "cloudwatch", "get-metric-statistics", "--namespace", "AWS/ApiGateway",
    "--metric-name", name, "--dimensions", `Name=ApiId,Value=${apiId}`,
    "--start-time", startTime, "--end-time", endTime, "--period", "60",
    percentile ? "--extended-statistics" : "--statistics", statistic
  );
  if (!Datapoints.length) return null;
  if (percentile) return Math.max(...Datapoints.map(item => item.ExtendedStatistics.p95));
  return Datapoints.reduce((sum, item) => sum + item[statistic], 0);
}

const api = {
  apiId, startTime, endTime,
  requests: metric("Count", "SampleCount"),
  clientErrors: metric("4xx", "Sum"),
  serverErrors: metric("5xx", "Sum"),
  worstMinuteP95Ms: metric("Latency", "p95")
};
const queues = {};
for (const task of ["PostProcessing", "ProfilePictureProcessing"]) {
  for (const suffix of ["Queue", "QueueDLQ"]) {
    const name = task + suffix;
    const { Attributes } = read(
      "sqs", "get-queue-attributes", "--queue-url", physicalId("AWS::SQS::Queue", name),
      "--attribute-names", "ApproximateNumberOfMessages", "ApproximateNumberOfMessagesNotVisible"
    );
    const waiting = Number(Attributes.ApproximateNumberOfMessages);
    const inFlight = Number(Attributes.ApproximateNumberOfMessagesNotVisible);
    if (![waiting, inFlight].every(Number.isSafeInteger)) throw new Error(`Missing ${name} counts.`);
    queues[name] = { waiting, inFlight };
  }
}
const deadLetters = Object.entries(queues).some(([name, counts]) =>
  name.endsWith("DLQ") && (counts.waiting || counts.inFlight)
);
console.log(JSON.stringify({ stack, api, queues }, null, 2));
if (api.serverErrors > 0 || deadLetters) process.exitCode = 2;
