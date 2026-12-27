# Local moderation transaction test

Run this optional check after changing moderation guards, indexes, audit records, report formats or private notices. It calls the moderation and Activity API handlers with synthetic gateway events and exercises their AWS SDK requests against DynamoDB Local. Normal `npm test` runs without a database.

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

## Coverage

- Changes rows between the final application checks and transaction evaluation to exercise permission revocation, comment and notification rollback, concurrent decisions and stale preview edits.
- Queries both indexes after hiding and restoring posts. Changes audience, version, creation date and deletion state to check stale restoration and paginated history.
- Checks that a moderator cannot review their own replies, including through old report formats. Verifies both queue and history cursors are tied to one moderator.
- Forces a notice key collision to prove that a failed delivery rolls back the whole decision. Checks exact stored and returned notice fields, recipient isolation, separate activity IDs, read updates and compatibility with clients that omit `?notices=1`.

The test does not exercise deployed IAM policies, production throughput, media signing or AWS services.
