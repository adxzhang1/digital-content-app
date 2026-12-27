import { createInterface } from "node:readline/promises";
import { DynamoDBClient, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { review, settings } from "./moderation.js";

async function main() {
  const config = settings(
    process.argv.slice(2),
    process.env,
    Boolean(process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY)
  );
  const db = DynamoDBDocumentClient.from(new DynamoDBClient({
    region: config.region,
    ignoreConfiguredEndpointUrls: true,
    maxAttempts: 2
  }));
  const terminal = createInterface({
    input: process.stdin, output: process.stdout, historySize: 0
  });
  try {
    await review(db, config, {
      print: line => console.log(line),
      ask: prompt => terminal.question(prompt)
    });
  } finally {
    terminal.close();
    db.destroy();
  }
}

// Do not print AWS errors, request contents or validation details to logs.
main().catch((error: unknown) => {
  if (error instanceof TransactionCanceledException) {
    console.error("Decision cancelled. Reload the inbox and review the latest report and post.");
    process.exitCode = 1;
    return;
  }
  console.error(
    "Review stopped. Use a private terminal, POSTS_TABLE_NAME, AWS_REGION and an authorized AWS profile.\n" +
    "Run node --import tsx packages/backend/src/ops/moderate.ts [list|resolve|hide-post|remove-comment]\n" +
    "If a decision was submitted, check the current report and post state before retrying."
  );
  process.exitCode = 1;
});
