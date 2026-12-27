import { createHash } from "node:crypto";
import { EncryptJWT, jwtDecrypt } from "jose";
import type { z } from "zod";
import type { Moderator } from "./moderator.js";

export class StaleReview extends Error {}

// A DynamoDB report key contains a private reporter ID. Never put it in
// plaintext in a browser, including inside an otherwise signed cursor.
// References expire, are purpose-specific, and die on role replacement.
type Purpose = "inbox" | "history" | "report" | "decision";
const issuer = "orbit-moderation-v1";

export function reference(moderator: Moderator, purpose: Purpose, data: object) {
  return new EncryptJWT({ data })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setIssuer(issuer)
    .setSubject(moderator.user.userId)
    .setAudience(purpose)
    .setIssuedAt()
    .setExpirationTime("15m")
    .encrypt(moderator.key);
}

export async function readReference<T>(
  moderator: Moderator, purpose: Purpose, token: string, schema: z.ZodType<T>
): Promise<T> {
  try {
    const { payload } = await jwtDecrypt(token, moderator.key, {
      keyManagementAlgorithms: ["dir"], contentEncryptionAlgorithms: ["A256GCM"],
      subject: moderator.user.userId, audience: purpose, issuer, requiredClaims: ["exp"]
    });
    return schema.parse(payload.data);
  } catch {
    throw new StaleReview();
  }
}

// Only used inside the encrypted reference to detect changes between
// inspection and submission. The transaction checks the fresh values again.
export function revision(fields: unknown[]) {
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}
