import { createInterface } from "node:readline/promises";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { options, reviewSupport } from "./support-inbox.js";

async function main() {
  const config = options(
    process.argv.slice(2), process.env,
    Boolean(process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY)
  );
  const db = DynamoDBDocumentClient.from(new DynamoDBClient({
    region: config.region, ignoreConfiguredEndpointUrls: true, maxAttempts: 2
  }));
  const terminal = createInterface({ input: process.stdin, output: process.stdout, historySize: 0 });
  try {
    await reviewSupport(db, config, {
      print: line => console.log(line),
      ask: prompt => terminal.question(prompt)
    });
  } finally {
    terminal.close();
    db.destroy();
  }
}

// Errors may include untrusted text or account information.
main().catch(() => {
  console.error(
    "Support review stopped. Use a private terminal, AWS_REGION, SUPPORT_TABLE_NAME and an authorized AWS profile.\n" +
    "Usage: node --import tsx orbit/packages/backend/src/ops/support.ts [list|view|reply|close]\n" +
    "After a failed confirmation, check the latest request before retrying."
  );
  process.exitCode = 1;
});
