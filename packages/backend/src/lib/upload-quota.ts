import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { setTimeout as sleep } from "node:timers/promises";
import { documentClient } from "./dynamodb.js";
import { requireEnv } from "./env.js";
import { json } from "./http.js";
import { activeOwnerCondition } from "./profile-state.js";

export const maxImageBytes = 10 * 1024 * 1024;
export const maxVideoBytes = 50 * 1024 * 1024;
export const maxVideoSeconds = 180;

function budget(value: number) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

// Debit on URL issuance, including abandoned uploads. The calendar day is
// part of the key, so delayed DynamoDB TTL cleanup never affects a new day.
type Reservation = { type: "AVATAR" | "POST"; imageBytes: number } | { type: "VIDEO" };

export function uploadQuotas(profileId: string, reservation: Reservation) {
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const expiresAt = Math.floor(now.valueOf() / 1000) + 2 * 86400;
  function limit(subject: string, category: string, max: number, debit = 1) {
    // A new counter can only be created if this whole reservation fits.
    const remaining = max - debit;
    return {
      Update: {
        TableName: requireEnv("POSTS_TABLE_NAME"),
        Key: { PK: `UPLOAD_QUOTA#${subject}`, SK: `${day}#${category}` },
        UpdateExpression: "SET expiresAt = :expiry ADD #used :debit",
        ConditionExpression: remaining >= 0
          ? "attribute_not_exists(#used) OR #used <= :remaining"
          : "attribute_exists(#used) AND #used <= :remaining",
        ExpressionAttributeNames: { "#used": "used" },
        ExpressionAttributeValues: {
          ":expiry": expiresAt, ":debit": debit, ":remaining": remaining
        }
      }
    };
  }

  if (reservation.type === "VIDEO") {
    const videoBudget = budget(Number(process.env.VIDEO_UPLOADS_PER_DAY ?? 20));
    return [limit(profileId, "POST", 20), limit(profileId, "VIDEO", 5), limit("SITE", "VIDEO", videoBudget)];
  }
  const imageBudget = budget(Number(process.env.IMAGE_UPLOAD_MIB_PER_DAY ?? 1024) * 1024 * 1024);
  return [
    limit(profileId, reservation.type, reservation.type === "AVATAR" ? 10 : 20),
    limit("SITE", "IMAGE_BYTES", imageBudget, reservation.imageBytes)
  ];
}

// Concurrent uploaders can contend for the same global budget counter.
// Only a rejected transaction is safe to resubmit, never an ambiguous timeout.
export async function reserveUpload(command: TransactWriteCommand) {
  for (let attempt = 0; ; attempt++) {
    try {
      await documentClient.send(command);
      return;
    } catch (error) {
      if (attempt >= 2 || !(error instanceof TransactionCanceledException) ||
          !error.CancellationReasons?.some(reason => reason.Code === "TransactionConflict") ||
          error.CancellationReasons.some(reason => reason.Code === "ConditionalCheckFailed")) throw error;
      await sleep((20 + Math.random() * 30) * 2 ** attempt);
    }
  }
}

export function uploadOwnerCheck(owner: { profileId: string; userId: string }) {
  return { ConditionCheck: {
    TableName: requireEnv("PROFILES_TABLE_NAME"),
    Key: { PK: "PROFILE#" + owner.profileId, SK: "METADATA" },
    ...activeOwnerCondition(owner)
  } };
}

// Both transactions write the reservation, check its owner and then debit quotas.
export function reservationError(error: unknown) {
  if (!(error instanceof TransactionCanceledException)) return;
  if (error.CancellationReasons?.[1]?.Code === "ConditionalCheckFailed") {
    return json(404, { code: "PROFILE_NOT_FOUND", message: "Profile not found." });
  }
  if (error.CancellationReasons?.slice(2).some(reason => reason.Code === "ConditionalCheckFailed")) {
    return json(429, {
      code: "UPLOAD_LIMIT",
      message: "The daily upload limit has been reached. Try again after midnight UTC."
    });
  }
}
