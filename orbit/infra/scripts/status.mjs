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
function physicalId(type, name, optional = false) {
  const match = resources.find(item =>
    item.ResourceType === type && new RegExp(`^${name}[A-F0-9]{8}$`).test(item.LogicalResourceId)
  );
  if (optional && !match) return undefined;
  if (!match?.PhysicalResourceId) throw new Error(`Missing ${name} in ${stack}.`);
  return match.PhysicalResourceId;
}

const apiId = physicalId("AWS::ApiGatewayV2::Api", "HttpApi");
const end = Math.floor(Date.now() / 60_000) * 60_000;
const startTime = new Date(end - 15 * 60_000).toISOString();
const endTime = new Date(end).toISOString();
function metric(namespace, dimension, name, statistic = "Sum") {
  const percentile = statistic === "p95";
  const { Datapoints } = read(
    "cloudwatch", "get-metric-statistics", "--namespace", namespace,
    "--metric-name", name, "--dimensions", dimension,
    "--start-time", startTime, "--end-time", endTime, "--period", "60",
    percentile ? "--extended-statistics" : "--statistics", statistic
  );
  if (!Datapoints.length) return null;
  if (percentile) return Math.max(...Datapoints.map(item => item.ExtendedStatistics.p95));
  return Datapoints.reduce((sum, item) => sum + item[statistic], 0);
}

const apiMetric = (name, statistic) => metric("AWS/ApiGateway", `Name=ApiId,Value=${apiId}`, name, statistic);
const api = {
  apiId, startTime, endTime,
  requests: apiMetric("Count", "SampleCount"),
  clientErrors: apiMetric("4xx"),
  serverErrors: apiMetric("5xx"),
  worstMinuteP95Ms: apiMetric("Latency", "p95")
};
const rule = physicalId("AWS::Events::Rule", "MediaConvertPostVideoCompletionRule");
const fn = physicalId("AWS::Lambda::Function", "CompletePostVideoProcessingHandler");
const delivery = name => metric("AWS/Events", `Name=RuleName,Value=${rule}`, name);
const execution = name => metric("AWS/Lambda", `Name=FunctionName,Value=${fn}`, name);
const videoCompletion = {
  deliveryFailures: delivery("FailedInvocations"),
  deliveryCaptureFailures: delivery("InvocationsFailedToBeSentToDlq"),
  handlerErrors: execution("Errors"),
  handlerThrottles: execution("Throttles"),
  handlerCaptureFailures: execution("DestinationDeliveryFailures")
};

const queues = {};
for (const name of [
  "PostProcessingQueue", "PostProcessingQueueDLQ",
  "ProfilePictureProcessingQueue", "ProfilePictureProcessingQueueDLQ", "VideoCompletionDLQ"
]) {
  // Operators can inspect a previous release before deploying the new queue.
  const url = physicalId("AWS::SQS::Queue", name, name === "VideoCompletionDLQ");
  if (!url) {
    queues[name] = null;
    continue;
  }
  const { Attributes } = read(
    "sqs", "get-queue-attributes", "--queue-url", url,
    "--attribute-names", "ApproximateNumberOfMessages", "ApproximateNumberOfMessagesNotVisible"
  );
  const waiting = Number(Attributes.ApproximateNumberOfMessages);
  const inFlight = Number(Attributes.ApproximateNumberOfMessagesNotVisible);
  if (![waiting, inFlight].every(Number.isSafeInteger)) throw new Error(`Missing ${name} counts.`);
  queues[name] = { waiting, inFlight };
}
const deadLetters = Object.entries(queues).some(([name, counts]) =>
  name.endsWith("DLQ") && counts && (counts.waiting || counts.inFlight)
);
console.log(JSON.stringify({ stack, api, videoCompletion, queues }, null, 2));
if (api.serverErrors > 0 || deadLetters || Object.values(videoCompletion).some(count => count > 0)) {
  process.exitCode = 2;
}
