import assert from "node:assert/strict";
import test from "node:test";
import type { APIGatewayProxyEventV2, APIGatewayRequestAuthorizerEventV2 } from "aws-lambda";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { requireOnboardedUser, requireVerifiedCreator } from "../lib/auth.js";
import { documentClient } from "../lib/dynamodb.js";

test("the Firebase token controls creator verification, independently of account setup", async t => {
  process.env.FIREBASE_SERVICE_ACCOUNT_PARAMETER_NAME = "service-account";
  process.env.USERS_TABLE_NAME = "users";
  const app = initializeApp({ projectId: "test-project" });
  t.after(() => deleteApp(app));
  const { handler } = await import("./firebase-authorizer.js");
  t.mock.method(documentClient, "send", async () => ({
    Item: { userId: "user", profileId: "creator", emailVerified: true }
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
    assert.equal(requireOnboardedUser(event).profileId, "creator");
    if (token === "verified") {
      assert.equal(requireVerifiedCreator(event).profileId, "creator");
    } else {
      assert.throws(() => requireVerifiedCreator(event), { code: "EMAIL_VERIFICATION_REQUIRED" });
    }
  }
});
