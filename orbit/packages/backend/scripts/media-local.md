# Offline media transaction tests

Run these checks after changing permanent deletion, media reservations, queue delivery, or post and avatar publication. They exercise the application handlers and actual DynamoDB expressions. The standard unit tests run independently.

## Run from the repository root

Use the repository's installed Node dependencies, a JDK on `PATH` or under `JAVA_HOME`, and an extracted copy of [DynamoDB Local](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.DownloadingAndRunning.html). Verify the downloaded archives against their publishers' checksums before extraction. This suite was tested with DynamoDB Local 3.3.2 and [Amazon Corretto 21](https://docs.aws.amazon.com/corretto/latest/corretto-21-ug/downloads-list.html).

```sh
node orbit/packages/backend/scripts/media-local.mjs /path/to/extracted-dynamodb-local
```

The default runs the media suite. Append `moderation` to run only the [moderation and private notice checks](moderation-local.md). Append `all` to run media followed by moderation, stopping on the first failed suite.

```sh
node orbit/packages/backend/scripts/media-local.mjs /path/to/extracted-dynamodb-local all
```

Each suite runs in a separate Node process with its own synthetic data. Both share one temporary database server.

Supply the directory containing `DynamoDBLocal.jar` and `DynamoDBLocal_lib`. The launcher starts its own in-memory server with telemetry disabled. It sets the Jetty listener to `127.0.0.1:18128` before startup and checks the bound address. Leave the port free. A port conflict or incompatible server layout prevents the tests from running. The launcher stops the server and removes its temporary files on exit. It downloads nothing.

The suite uses dummy credentials and checks every resolved database request against the loopback address. It creates uniquely named posts and profiles tables, including both post indexes, and drops only tables it created. The media and queue clients use in-process stubs. Unexpected MediaConvert and SSM calls fail the suite. Sharp processes a small synthetic PNG.

## Checks

- **Permanent deletion.** Confirm owner authorization, busy jobs, failed uploads, legacy soft deletion and expired leases. Change ownership immediately before the withdrawal transaction. Simulate a partial S3 deletion and check that both indexes stay clear, a duplicate is blocked during the lease, and an owner retry leaves a 24-hour receipt.
- **Post and avatar handoff.** Lose an SQS acknowledgment, preserve the upload expiration, reject edits, throttle immediate repeats and race two retries. Only one retry may send the original ticket. Verify early worker completion survives producer confirmation.
- **Delivery and publication.** Reject incorrect tickets, process a delayed valid ticket, ignore duplicate deliveries and preserve compatibility with previously confirmed jobs. Reassign the profile immediately before the publication transaction and check rollback and output cleanup.

The tests move deadlines and remove an expired local row explicitly to model asynchronous TTL cleanup. A producer cannot submit an expired reservation again. A delivery already authorized before expiry can finish if the row remains. Once removed, the row must stay absent. The suite does not verify hosted IAM, real SQS timing, S3 storage, or MediaConvert jobs.
