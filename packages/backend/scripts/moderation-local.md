# Local moderation transaction test

Run this optional check after changing moderation guards, indexes, audit records or the shape of a report. It calls the actual API handler with synthetic gateway events and exercises its AWS SDK requests against DynamoDB Local. Normal `npm test` runs without a database.

## Start a disposable local service

Use [DynamoDB Local from AWS](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.DownloadingAndRunning.html). The test was verified with DynamoDB Local 3.3.2 and [Amazon Corretto 21](https://docs.aws.amazon.com/corretto/latest/corretto-21-ug/downloads-list.html). If using the downloadable archives, check each file against the SHA-256 digest from its download page.

For an existing local copy of the official Docker image, map only the loopback interface. This command uses the cached image and stores data in memory.

```sh
docker run --pull=never --rm -p 127.0.0.1:18127:8000 amazon/dynamodb-local \
  -jar DynamoDBLocal.jar -inMemory -sharedDb -disableTelemetry
```

Alternatively run the Java archive inside an isolated local environment with external inbound traffic blocked. The standalone Java CLI can listen on all interfaces. From the extracted directory, start the server with these options.

```sh
java -Djava.library.path=./DynamoDBLocal_lib -jar DynamoDBLocal.jar \
  -port 18127 -inMemory -sharedDb -disableTelemetry -cors http://127.0.0.1:18127
```

## Run from the repository root

```sh
node --import tsx packages/backend/scripts/moderation-local.ts
```

The runner takes no arguments. It replaces AWS settings in its own process with dummy credentials and checks every DynamoDB request against `http://127.0.0.1:18127/` before sending it. Each invocation creates three uniquely named local tables, including both real post indexes, then drops only the tables it created. Stop the local server with Ctrl+C when finished.

The test changes rows between the handler’s final reads and DynamoDB transaction evaluation. It checks permission revocation, single-winner decisions, comment and notification rollback, post hiding and restoration, private visibility, preview edits and filtered pagination. It does not exercise deployed IAM policies, production throughput, media signing or AWS services.
