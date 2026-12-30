import { createInterface } from "node:readline/promises";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { administer, options } from "./moderator-grants.js";

async function main() {
  const config = options(
    process.argv.slice(2), process.env,
    Boolean(process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY)
  );
  const db = DynamoDBDocumentClient.from(new DynamoDBClient({
    region: config.region, ignoreConfiguredEndpointUrls: true, maxAttempts: 1
  }));
  const terminal = createInterface({ input: process.stdin, output: process.stdout, historySize: 0 });
  try {
    await administer(db, config, {
      print: line => console.log(line),
      ask: prompt => terminal.question(prompt)
    });
  } finally {
    terminal.close();
    db.destroy();
  }
}

// Never print SDK errors, database records, or request parameters.
main().catch(() => {
  console.error(
    "Moderator access check stopped. Verify the private terminal, AWS account, region, role and table names.\n" +
    "Usage: node --import tsx orbit/packages/backend/src/ops/moderator-access.ts status|grant|revoke\n" +
    "After a failed change, check status again before retrying."
  );
  process.exitCode = 1;
});
