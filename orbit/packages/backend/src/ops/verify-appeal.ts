import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { options, verifyRecipient } from "./appeal-recipient.js";

async function main() {
  const config = options(process.argv.slice(2), process.env,
    Boolean(process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY));
  const db = DynamoDBDocumentClient.from(new DynamoDBClient({
    region: config.region, ignoreConfiguredEndpointUrls: true, maxAttempts: 1
  }));
  // Keep both identifiers out of the terminal's output and input history.
  const input = createInterface({
    input: process.stdin, terminal: true, historySize: 0,
    output: new Writable({ write(_chunk, _encoding, done) { done(); } })
  });
  try {
    await verifyRecipient(command => db.send(command, { abortSignal: AbortSignal.timeout(10_000) }), config, {
      print: line => console.log(line),
      async ask(prompt) {
        process.stdout.write(prompt);
        const answer = await input.question("");
        process.stdout.write("\n");
        return answer;
      }
    });
  } finally {
    input.close();
    db.destroy();
  }
}

main().catch(() => {
  // Even an SDK failure can include request keys. Never echo the exception.
  console.error("Verification stopped. Check the private terminal, role, account, region and table names.");
  process.exitCode = 1;
});
