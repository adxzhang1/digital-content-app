import { validate, version } from "uuid";

export function mappingKey(firebaseUid: string) {
  return { PK: "FIREBASE_UID#" + firebaseUid, SK: "METADATA" };
}

export function isAccountId(value: unknown, prefix: "u_" | "p_"): value is string {
  if (typeof value !== "string" || !value.startsWith(prefix)) return false;
  const id = value.slice(prefix.length);
  return validate(id) && version(id) === 7 && id === id.toLowerCase();
}

// Buffer.from(hex, "hex") alone accepts truncated and malformed input.
export function isModeratorKey(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}
