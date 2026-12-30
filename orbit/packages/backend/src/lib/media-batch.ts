import type { SQSBatchResponse, SQSEvent } from "aws-lambda";

// Keep decode memory bounded even for multi-photo posts. SQS should only
// retry the failing record, never every other job sharing the same batch.
export async function processMediaBatch(
  event: SQSEvent, process: (body: string, attempt: number) => Promise<void>
): Promise<SQSBatchResponse> {
  const batchItemFailures: SQSBatchResponse["batchItemFailures"] = [];
  for (const record of event.Records) {
    try {
      await process(record.body, Number(record.attributes?.ApproximateReceiveCount ?? 1));
    } catch (error) {
      console.error("Media worker failed", {
        id: record.messageId,
        name: error instanceof Error ? error.name : "Unknown"
      });
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
}

export function shouldRetry(error: unknown, attempt: number) {
  if (!(error instanceof Error) || attempt >= 5) return false;
  const sdkError = error as Error & {
    $metadata?: { httpStatusCode?: number };
    $retryable?: unknown;
  };
  const status = sdkError.$metadata?.httpStatusCode ?? 0;
  return Boolean(sdkError.$retryable) || status === 429 || status >= 500 ||
    ["TimeoutError", "ThrottlingException", "TransactionCanceledException",
      "ProvisionedThroughputExceededException"].includes(error.name);
}
