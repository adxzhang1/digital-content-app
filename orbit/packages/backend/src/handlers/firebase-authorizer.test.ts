import assert from "node:assert/strict";
import test from "node:test";
import type { APIGatewayProxyEventV2, APIGatewayRequestAuthorizerEventV2 } from "aws-lambda";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { v7 as uuidv7 } from "uuid";
import { requireOnboardedUser, requireVerifiedCreator } from "../lib/auth.js";
import { documentClient } from "../lib/dynamodb.js";

const userId = "u_" + uuidv7();
const profileId = "p_" + uuidv7();

test("only a verified token with a valid mapping grant adds a moderator menu hint", async t => {
  process.env.FIREBASE_SERVICE_ACCOUNT_PARAMETER_NAME = "service-account";
  process.env.USERS_TABLE_NAME = "users";
  const app = initializeApp({ projectId: "test-project" });
  t.after(() => deleteApp(app));
  const { handler } = await import("./firebase-authorizer.js");
  const grant = "a1".repeat(32);
  let moderatorKey: unknown = grant;
  t.mock.method(documentClient, "send", async () => ({
    Item: { userId, profileId, moderatorKey, canModerate: true }
  }));
  t.mock.method(getAuth(), "verifyIdToken", async (token: string) => ({
    uid: "uid", email: "viewer@example.org", email_verified: token === "verified", canModerate: true
  }));
  const authorize = (token: string) => handler({
    headers: { authorization: "Bearer " + token, canModerate: "true" }
  } as unknown as APIGatewayRequestAuthorizerEventV2);
  const verified = await authorize("verified");
  assert.deepEqual(verified.context, {
    firebaseUid: "uid", userId, profileId, email: "viewer@example.org", emailVerified: true, canModerate: true
  });
  assert.equal(Object.hasOwn((await authorize("unverified")).context, "canModerate"), false);
  for (moderatorKey of [undefined, null, true, [grant], grant.toUpperCase(), grant.slice(2), grant + "00", "z".repeat(64)]) {
    const result = await authorize("verified");
    assert.equal(result.isAuthorized, true);
    assert.deepEqual(result.context, {
      firebaseUid: "uid", userId, profileId, email: "viewer@example.org", emailVerified: true
    });
  }
});

test("malformed and duplicate credentials stop before verification or table reads", async t => {
  process.env.FIREBASE_SERVICE_ACCOUNT_PARAMETER_NAME = "service-account";
  process.env.USERS_TABLE_NAME = "users";
  const app = initializeApp({ projectId: "test-project" });
  t.after(() => deleteApp(app));
  const { handler } = await import("./firebase-authorizer.js");
  const verify = t.mock.method(getAuth(), "verifyIdToken", async () => ({ uid: "uid" }));
  const read = t.mock.method(documentClient, "send", async () => ({}));
  for (const headers of [
    {}, { authorization: "Bearer" }, { authorization: "Bearer " }, { authorization: "Basic account" },
    { authorization: "Bearer first second" }, { authorization: "Bearer first, Bearer second" },
    { authorization: "Bearer first", Authorization: "Bearer second" }
  ]) {
    const result = await handler({ headers } as unknown as APIGatewayRequestAuthorizerEventV2);
    assert.equal(result.isAuthorized, false);
  }
  assert.equal(verify.mock.callCount(), 0);
  assert.equal(read.mock.callCount(), 0);
});

test("each authorizer invocation checks revocation, denies disabled or revoked sessions and fails closed on outages", async t => {
  process.env.FIREBASE_SERVICE_ACCOUNT_PARAMETER_NAME = "service-account";
  process.env.USERS_TABLE_NAME = "users";
  const app = initializeApp({ projectId: "test-project" });
  t.after(() => deleteApp(app));
  const { handler } = await import("./firebase-authorizer.js");
  const read = t.mock.method(documentClient, "send", async () => ({ Item: { userId, profileId } }));
  let errorCode: string | undefined;
  const verify = t.mock.method(getAuth(), "verifyIdToken", async (_token: string, checkRevoked?: boolean) => {
    if (errorCode && checkRevoked) throw Object.assign(new Error("Verification failed"), { code: errorCode });
    return { uid: "uid", email: "test@example.org", email_verified: true };
  });
  const token = "test.abc_123.signature-456";
  const event = {
    headers: { Authorization: `bEaReR ${token}` }
  } as unknown as APIGatewayRequestAuthorizerEventV2;
  assert.equal((await handler(event)).isAuthorized, true);
  for (const code of ["auth/user-disabled", "auth/id-token-revoked", "auth/user-not-found", "app/network-error"]) {
    errorCode = code;
    assert.deepEqual(await handler(event), { isAuthorized: false, context: { firebaseUid: "" } });
  }
  assert.equal(read.mock.callCount(), 1);
  errorCode = undefined;
  assert.equal((await handler(event)).isAuthorized, true);
  assert.equal(read.mock.callCount(), 2);
  assert.equal(verify.mock.callCount(), 6);
  for (const call of verify.mock.calls) assert.deepEqual(call.arguments, [token, true]);
});

test("the Firebase token controls creator verification, independently of account setup", async t => {
  process.env.FIREBASE_SERVICE_ACCOUNT_PARAMETER_NAME = "service-account";
  process.env.USERS_TABLE_NAME = "users";
  const app = initializeApp({ projectId: "test-project" });
  t.after(() => deleteApp(app));
  const { handler } = await import("./firebase-authorizer.js");
  t.mock.method(documentClient, "send", async () => ({
    Item: { userId, profileId, emailVerified: true }
  }));
  t.mock.method(getAuth(), "verifyIdToken", async (token: string) => ({
    uid: "uid",
    email: token === "missing" ? undefined : "creator@example.org",
    email_verified: token !== "unverified"
  }));
  for (const token of ["unverified", "missing", "verified"]) {
    const result = await handler({
      headers: { authorization: `Bearer ${token}`, emailVerified: "true" }
    } as unknown as APIGatewayRequestAuthorizerEventV2);
    assert.equal(result.isAuthorized, true);
    const event = {
      requestContext: { authorizer: { lambda: result.context } }
    } as unknown as APIGatewayProxyEventV2;
    assert.equal(requireOnboardedUser(event).userId, userId);
    assert.equal(requireOnboardedUser(event).profileId, profileId);
    if (token === "verified") {
      assert.equal(requireVerifiedCreator(event).profileId, profileId);
    } else {
      assert.throws(() => requireVerifiedCreator(event), { code: "EMAIL_VERIFICATION_REQUIRED" });
    }
  }
});

test("missing account rows allow onboarding and malformed rows deny access", async t => {
  process.env.FIREBASE_SERVICE_ACCOUNT_PARAMETER_NAME = "service-account";
  process.env.USERS_TABLE_NAME = "users";
  const app = initializeApp({ projectId: "test-project" });
  t.after(() => deleteApp(app));
  const { handler } = await import("./firebase-authorizer.js");
  let item: Record<string, unknown> | undefined;
  t.mock.method(documentClient, "send", async () => ({ Item: item }));
  t.mock.method(getAuth(), "verifyIdToken", async (uid: string) => ({
    uid, email: "viewer@example.org", email_verified: true
  }));
  const authorize = (uid: string) => handler({
    headers: { authorization: `Bearer ${uid}` }
  } as unknown as APIGatewayRequestAuthorizerEventV2);

  const fresh = await authorize("new-user");
  assert.equal(fresh.isAuthorized, true);
  assert.equal(fresh.context.firebaseUid, "new-user");
  assert.equal(fresh.context.userId, undefined);
  assert.equal(fresh.context.profileId, undefined);

  for (const malformed of [
    {}, { userId }, { profileId }, { userId: null, profileId }, { userId, profileId: 42 },
    { userId: [userId], profileId }, { userId, profileId: "" },
    { userId: "undefined", profileId }, { userId, profileId: "p_invalid" },
    { userId: profileId, profileId: userId }, { userId, profileId: profileId + "#other" },
    { userId, profileId: "p_762d2ba7-6f3d-4ffd-9bc1-a32937e98e9a" },
    { userId: "u_762D2BA7-6F3D-7FFD-9BC1-A32937E98E9A", profileId }
  ]) {
    item = malformed;
    assert.deepEqual(await authorize("viewer"), { isAuthorized: false, context: { firebaseUid: "" } });
  }

  item = { userId, profileId };
  const known = await authorize("existing-user");
  assert.equal(known.isAuthorized, true);
  assert.equal(known.context.userId, userId);
  assert.equal(known.context.profileId, profileId);
});
