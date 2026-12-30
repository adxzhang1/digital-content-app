import assert from "node:assert/strict";
import test from "node:test";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import type { AuthenticatedUser } from "../lib/auth.js";
import { documentClient } from "../lib/dynamodb.js";
import { handler as subscriptions } from "./get-subscriptions.js";

function request(user?: AuthenticatedUser) {
  return { requestContext: { authorizer: { lambda: user } } } as unknown as APIGatewayProxyEventV2;
}

const viewer = { firebaseUid: "uid", userId: "viewer", profileId: "creator" };

test("protected routes return the usual authentication or onboarding error before reading data", async t => {
  t.mock.method(documentClient, "send", () => assert.fail("unexpected database call"));
  const anonymous = await subscriptions(request());
  assert.equal(anonymous.statusCode, 401);
  assert.equal(JSON.parse(anonymous.body!).code, "AUTHENTICATION_REQUIRED");
  assert.equal(anonymous.headers?.["cache-control"], "private, no-store");

  const pending = await subscriptions(request({ firebaseUid: "uid" }));
  assert.equal(pending.statusCode, 403);
  assert.equal(JSON.parse(pending.body!).code, "ONBOARDING_REQUIRED");
});

test("profile picture and post reservations retain their validation order", async t => {
  process.env.MEDIA_BUCKET_NAME = "media";
  process.env.PROFILES_TABLE_NAME = "profiles";
  const { handler: avatar } = await import("./create-profile-picture-upload.js");
  const { handler: post } = await import("./create-post-upload.js");
  t.mock.method(documentClient, "send", () => assert.fail("unexpected database call"));
  const malformed = { ...request(viewer), body: "{" };
  assert.equal(JSON.parse((await avatar(malformed)).body!).code, "EMAIL_VERIFICATION_REQUIRED");
  assert.equal(JSON.parse((await post(malformed)).body!).code, "INVALID_JSON");
});

test("a non-authentication failure with a status code still propagates", async t => {
  process.env.SUBSCRIPTIONS_TABLE_NAME = "subscriptions";
  const failure = Object.assign(new Error("Database unavailable"), { statusCode: 403 });
  t.mock.method(documentClient, "send", async () => { throw failure; });
  await assert.rejects(subscriptions(request(viewer)), error => error === failure);
});
