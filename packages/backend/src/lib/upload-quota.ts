import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { requireEnv } from "./env.js";
import { json } from "./http.js";

export const maxImageBytes = 10 * 1024 * 1024;
export const maxVideoBytes = 50 * 1024 * 1024;
export const maxVideoSeconds = 180;

function videoBudget() {
  const value = Number(process.env.VIDEO_UPLOADS_PER_DAY ?? 20);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

// Debit on URL issuance, including abandoned uploads. The calendar day is
// part of the key, so delayed DynamoDB TTL cleanup never affects a new day.
export function uploadQuotas(profileId: string, type: "AVATAR" | "POST" | "VIDEO") {
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const expiresAt = Math.floor(now.valueOf() / 1000) + 2 * 86400;
  function limit(subject: string, category: string, max: number) {
    return {
      Update: {
        TableName: requireEnv("POSTS_TABLE_NAME"),
        Key: { PK: `UPLOAD_QUOTA#${subject}`, SK: `${day}#${category}` },
        UpdateExpression: "SET expiresAt = :expiry ADD #used :one",
        ConditionExpression: max > 0
          ? "attribute_not_exists(#used) OR #used < :max"
          : "attribute_exists(#used) AND #used < :max",
        ExpressionAttributeNames: { "#used": "used" },
        ExpressionAttributeValues: {
          ":expiry": expiresAt, ":one": 1, ":max": max
        }
      }
    };
  }

  if (type === "AVATAR") return [limit(profileId, "AVATAR", 10)];
  const limits = [limit(profileId, "POST", 20)];
  if (type === "VIDEO") {
    limits.push(limit(profileId, "VIDEO", 5), limit("SITE", "VIDEO", videoBudget()));
  }
  return limits;
}

// Transactions append quota checks after the upload metadata write.
export function quotaError(error: unknown, offset: number) {
  if (error instanceof TransactionCanceledException &&
      error.CancellationReasons?.slice(offset).some(reason => reason.Code === "ConditionalCheckFailed")) {
    return json(429, {
      code: "UPLOAD_LIMIT",
      message: "The daily upload limit has been reached. Try again after midnight UTC."
    });
  }
}
