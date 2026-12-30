import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { SSMClient } from "@aws-sdk/client-ssm";
import type { APIGatewayRequestAuthorizerEventV2 } from "aws-lambda";
import { getSignedCloudFrontUrl } from "./media-signer.js";

test("concurrent signatures share SSM reads and recover from rejected and malformed parameters", async t => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  let reads = 0;
  t.mock.method(SSMClient.prototype, "send", async () => {
    reads++;
    if (reads === 1) throw new Error("Service temporarily unavailable");
    return { Parameter: { Value: reads === 2 ? "invalid" : pem } };
  });
  const sign = () => getSignedCloudFrontUrl("https://cdn.test/post", {
    baseUrl: "https://cdn.test", keyPairId: "pair", privateKeyParameterName: "media-key",
    expiresInSeconds: 60
  });
  await assert.rejects(Promise.all([sign(), sign()]), /temporarily unavailable/);
  assert.equal(reads, 1);
  await assert.rejects(sign());
  const urls = await Promise.all([sign(), sign(), sign()]);
  for (const url of urls) assert.ok(new URL(url).searchParams.has("Signature"));
  await sign();
  assert.equal(reads, 3);
});

test("authorizer fails closed on SSM failure and retries initialization on the next invocation", async t => {
  Object.assign(process.env, {
    FIREBASE_SERVICE_ACCOUNT_PARAMETER_NAME: "firebase", USERS_TABLE_NAME: "users"
  });
  const { handler } = await import("../handlers/firebase-authorizer.js");
  let reads = 0;
  t.mock.method(SSMClient.prototype, "send", async () => {
    reads++;
    throw new Error("Unavailable");
  });
  const event = { headers: { authorization: "Bearer test" } } as unknown as APIGatewayRequestAuthorizerEventV2;
  assert.equal((await handler(event)).isAuthorized, false);
  assert.equal((await handler(event)).isAuthorized, false);
  assert.equal(reads, 2);
});
