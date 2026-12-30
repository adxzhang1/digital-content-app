import { randomUUID } from "node:crypto";
import type { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { GetCommand, UpdateCommand, type UpdateCommandInput } from "@aws-sdk/lib-dynamodb";
import { SendMessageCommand } from "@aws-sdk/client-sqs";
import { documentClient } from "./dynamodb.js";
import { json } from "./http.js";
import { sqsClient } from "./sqs.js";

type Job = { postId: string } | { profileId: string; imageId: string };
type Submission = {
  table: string;
  queue: string;
  job: Job;
  owner: string;
  condition: string;
  assignments: string;
  names?: Record<string, string>;
  values: NonNullable<UpdateCommandInput["ExpressionAttributeValues"]>;
};
type Result = { status: "queued"; createdAt?: string } |
  { status: "conflict" | "cooldown" | "unavailable" };

export function queueProblem(status: "cooldown" | "unavailable") {
  return status === "cooldown"
    ? json(429, { code: "QUEUE_RETRY_LATER", message: "Wait 10 seconds before trying again." })
    : json(503, {
        code: "QUEUE_UNAVAILABLE",
        message: "Processing could not be confirmed. Check the status before trying again."
      });
}

const key = (job: Job) => ({
  PK: "postId" in job ? "POST#" + job.postId : "PROFILE_IMAGE#" + job.imageId,
  SK: "METADATA"
});

const conflict = (error: unknown): error is ConditionalCheckFailedException =>
  error instanceof Error && error.name === "ConditionalCheckFailedException";

// The producer can confirm a successful send. If it dies before doing so,
// receipt of the same ticket by the worker is also proof of delivery.
async function accept(table: string, job: Job, ticket: string) {
  const expiry = "postId" in job ? "expiresAt" : "uploadExpiresAt";
  try {
    const result = await documentClient.send(new UpdateCommand({
      TableName: table, Key: key(job),
      ConditionExpression: "#status = :uploading AND queueTicket = :ticket",
      UpdateExpression: "SET #status = :processing REMOVE " + expiry + ", queueTicket, queueRetryAt",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: {
        ":uploading": "UPLOADING", ":processing": "PROCESSING", ":ticket": ticket
      },
      ReturnValues: "ALL_NEW"
    }));
    return result.Attributes;
  } catch (error) {
    if (conflict(error)) return; // The other side may already have advanced the record.
    throw error;
  }
}

export async function queueMedia(submission: Submission): Promise<Result> {
  const { table, queue, job, owner, condition, assignments, names, values } = submission;
  const now = Math.floor(Date.now() / 1000);
  let staged;
  try {
    // Leave the reservation expiring until SQS has acknowledged the job.
    // A retry after an ambiguous send reuses the same ticket and payload.
    const result = await documentClient.send(new UpdateCommand({
      TableName: table, Key: key(job),
      ConditionExpression: "#status = :uploading AND profileId = :owner AND " + condition +
        " AND (attribute_not_exists(queueTicket) OR queueRetryAt <= :now)",
      UpdateExpression: "SET " + assignments +
        ", queueTicket = if_not_exists(queueTicket, :candidate), queueRetryAt = :retry",
      ExpressionAttributeNames: { ...names, "#status": "status" },
      ExpressionAttributeValues: {
        ...values, ":owner": owner, ":uploading": "UPLOADING", ":now": now,
        ":candidate": randomUUID(), ":retry": now + 10
      },
      ReturnValues: "ALL_NEW",
      ReturnValuesOnConditionCheckFailure: "ALL_OLD"
    }));
    staged = result.Attributes;
  } catch (error) {
    if (!conflict(error)) throw error;
    // The SDK returns the previous item in DynamoDB's wire format on failure.
    // Never echo that item or expose another profile's attempts.
    const previous = error.Item;
    if (previous?.profileId?.S === owner && previous.status?.S === "UPLOADING" &&
        Number(previous.queueRetryAt?.N) > now) return { status: "cooldown" };
    return { status: "conflict" };
  }

  const ticket = staged?.queueTicket;
  if (typeof ticket !== "string" || !ticket) throw new Error("Missing media queue ticket.");
  try {
    await sqsClient.send(new SendMessageCommand({
      QueueUrl: queue,
      MessageBody: JSON.stringify({ ...job, queueTicket: ticket })
    }));
  } catch {
    // SQS might have accepted the message even though the response was lost.
    // Do not mark the job failed or undo a worker's concurrent publication.
    return { status: "unavailable" };
  }

  try {
    await accept(table, job, ticket);
  } catch {
    // SQS is durable at this point. The worker can finish the transition.
    console.warn("Media handoff awaiting worker confirmation.");
  }
  return { status: "queued", createdAt: staged?.createdAt };
}

export async function processingMedia(table: string, job: Job, ticket?: string) {
  const read = async () => (await documentClient.send(new GetCommand({
    TableName: table, Key: key(job), ConsistentRead: true
  }))).Item;
  const item = await read();
  // Already-confirmed jobs include messages from before the ticket rollout.
  if (item?.status !== "UPLOADING") return item;
  if (typeof ticket !== "string" || !ticket || item.queueTicket !== ticket) return;
  if ("postId" in job ? job.postId !== item.postId :
    job.profileId !== item.profileId || job.imageId !== item.imageId) return;
  // A conditional conflict means the producer (or a duplicate delivery)
  // won the race. Read once more so the only delivery is never discarded.
  return await accept(table, job, ticket) ?? await read();
}
