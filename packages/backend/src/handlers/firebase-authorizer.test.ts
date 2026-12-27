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
