import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { documentClient } from "./dynamodb.js";
import { requireEnv } from "./env.js";

// Fixed slots cap storage per account with no read-before-write count race.
export const slot = z.string().regex(/^[1-8]$/);
const creator = z.string().regex(/^(?:p_[A-Za-z0-9_-]{1,96}|orbit-[a-z0-9-]{1,32})$/);
export const orbitInput = z.strictObject({
  title: z.string().trim().min(1).max(36).regex(/^[^\x00-\x1f\x7f]+$/),
  theme: z.enum(["ember", "lunar", "ocean", "citrus"]),
  profileIds: z.array(creator).min(1).max(8).refine(ids => new Set(ids).size === ids.length),
  revision: z.uuid().optional()
});
export const orbitRecord = orbitInput.extend({
  orbitId: slot,
  revision: z.uuid(),
  updatedAt: z.iso.datetime()
});

export function orbitKey(userId: string, orbitId: string) {
  return { PK: "ORBITS#" + userId, SK: "ORBIT#" + orbitId };
}

export function storedOrbit(item: Record<string, unknown>) {
  const { orbitId, title, theme, profileIds, revision, updatedAt } = item;
  const value = orbitRecord.safeParse({ orbitId, title, theme, profileIds, revision, updatedAt });
  return value.success && item.SK === "ORBIT#" + value.data.orbitId ? value.data : undefined;
}

// A collection is a list of candidates, never an access grant. The feed
// hydrator must still recheck each post against the viewer's current rights.
export async function orbitMembers(userId: string, orbitId: string) {
  const { Item } = await documentClient.send(new GetCommand({
    TableName: requireEnv("USERS_TABLE_NAME"),
    Key: orbitKey(userId, orbitId),
    ConsistentRead: true
  }));
  return (Item && storedOrbit(Item)?.profileIds.filter(id => !id.startsWith("orbit-"))) ?? [];
}
