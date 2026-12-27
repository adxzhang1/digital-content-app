import type {
  APIGatewayRequestAuthorizerEventV2,
  APIGatewaySimpleAuthorizerWithContextResult
} from "aws-lambda";
import {
  GetParameterCommand,
  SSMClient
} from "@aws-sdk/client-ssm";
import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { validate, version } from "uuid";
import { documentClient } from "../lib/dynamodb.js";
import { requireEnv } from "../lib/env.js";
import type { AuthenticatedUser } from "../lib/auth.js";

const firebaseServiceAccountParameterName = requireEnv(
  "FIREBASE_SERVICE_ACCOUNT_PARAMETER_NAME"
);
const usersTableName = requireEnv("USERS_TABLE_NAME");
const ssmClient = new SSMClient({});

let firebaseAppPromise: Promise<void> | undefined;

const initializeFirebaseApp = async () => {
  if (getApps().length > 0) {
    return;
  }

  firebaseAppPromise ??= (async () => {
    const result = await ssmClient.send(
      new GetParameterCommand({
        Name: firebaseServiceAccountParameterName,
        WithDecryption: true
      })
    );
    const serviceAccount = result.Parameter?.Value;

    if (!serviceAccount) {
      throw new Error("Firebase service account parameter is empty.");
    }

    initializeApp({
      credential: cert(JSON.parse(serviceAccount) as object)
    });
  })().catch(error => {
    // A transient SSM failure should deny this request and allow the next
    // invocation to initialize, even if Lambda keeps this environment warm.
    firebaseAppPromise = undefined;
    throw error;
  });

  await firebaseAppPromise;
};

const unauthorized = (): APIGatewaySimpleAuthorizerWithContextResult<AuthenticatedUser> => ({
  isAuthorized: false,
  context: {
    firebaseUid: ""
  }
});

function getBearerToken(headers: APIGatewayRequestAuthorizerEventV2["headers"]) {
  const values = Object.entries(headers ?? {}).filter(([key]) => key.toLowerCase() === "authorization");
  // API Gateway may combine duplicate header values with commas. Accept
  // exactly one credential and leave JWT verification to Firebase.
  if (values.length !== 1) return;
  return values[0][1]?.match(/^Bearer +([a-zA-Z0-9._-]+)$/i)?.[1];
}

function isAccountId(value: unknown, prefix: "u_" | "p_"): value is string {
  if (typeof value !== "string" || !value.startsWith(prefix)) return false;
  const id = value.slice(prefix.length);
  return validate(id) && version(id) === 7 && id === id.toLowerCase();
}

const resolveInternalUser = async (
  firebaseUid: string
): Promise<Pick<AuthenticatedUser, "userId" | "profileId">> => {
  const result = await documentClient.send(
    new GetCommand({
      TableName: usersTableName,
      ConsistentRead: true,
      Key: {
        PK: `FIREBASE_UID#${firebaseUid}`,
        SK: "METADATA"
      }
    })
  );

  if (!result.Item) {
    return {};
  }

  // Only a missing row denotes a new account. Never coerce incomplete
  // mappings into shared keys such as USER#undefined or PROFILE#null.
  const { userId, profileId } = result.Item;
  if (!isAccountId(userId, "u_") || !isAccountId(profileId, "p_")) {
    throw new Error("Invalid account mapping.");
  }
  return { userId, profileId };
};

export async function handler(
  event: APIGatewayRequestAuthorizerEventV2
): Promise<APIGatewaySimpleAuthorizerWithContextResult<AuthenticatedUser>> {
  try {
    const token = getBearerToken(event.headers);

    if (!token) {
      return unauthorized();
    }

    await initializeFirebaseApp();

    // API Gateway caches this identity for one minute across protected
    // routes. On every cache miss check disabled users and revoked sessions.
    const decodedToken = await getAuth().verifyIdToken(token, true);
    const internalUser = await resolveInternalUser(decodedToken.uid);

    return {
      isAuthorized: true,
      context: {
        firebaseUid: decodedToken.uid,
        email: decodedToken.email ?? "",
        emailVerified: Boolean(decodedToken.email) && decodedToken.email_verified === true,
        ...internalUser
      }
    };
  } catch {
    return unauthorized();
  }
}
