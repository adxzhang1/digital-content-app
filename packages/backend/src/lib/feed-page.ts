import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { documentClient } from "./dynamodb.js";
import { requireEnv } from "./env.js";
import { feedPartitions } from "./feed-index.js";
import { followedCreators, profileIdPattern } from "./follows.js";
import { orbitMembers, slot } from "./orbits.js";

const creatorBatchSize = 12;
const profileId = z.string().regex(profileIdPattern);
const sortKey = z.string().regex(
  /^POST#\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z#[A-Za-z0-9_-]{1,100}$/
);
const cursorSchema = z.strictObject({
  before: sortKey.optional(),
  afterProfile: profileId.optional(),
  following: z.boolean(),
  orbitId: slot.optional()
});
type Cursor = z.infer<typeof cursorSchema>;

export function parseFeedQuery(
  params: Record<string, string | undefined> = {},
  authenticated: boolean
) {
  const { cursor, following = "false", limit = "8", orbitId } = params;
  if (!/^([1-9]|1[0-2])$/.test(limit) || !["true", "false"].includes(following)) return;
  const isFollowing = following === "true";
  if (isFollowing && !authenticated) return;
  if (orbitId !== undefined && (isFollowing || !authenticated || !slot.safeParse(orbitId).success)) return;
  if (cursor === undefined) return { limit: Number(limit), following: isFollowing, orbitId };
  // A cursor supplies only a time boundary and a position in the viewer's own
  // follow list. It never selects a table, partition, user or access level.
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(cursor)) return;
  try {
    const value = cursorSchema.safeParse(JSON.parse(Buffer.from(cursor, "base64url").toString()));
    if (!value.success || value.data.following !== isFollowing || value.data.orbitId !== orbitId) return;
    if (!isFollowing && value.data.afterProfile) return;
    return { limit: Number(limit), ...value.data };
  } catch {
    return;
  }
}

function encodeCursor(position: Cursor) {
  return Buffer.from(JSON.stringify(position)).toString("base64url");
}

export type Candidate = {
  PK: string;
  sort: string;
  partition: string;
};

// Both indexes use POST#<ISO time>#<id>. The last emitted key is an exclusive
// upper bound on every partition, including ties at the same millisecond.
export async function feedPage(query: Cursor & { limit: number }, userId?: string) {
  const { following, limit, before, afterProfile, orbitId } = query;
  if ((following || orbitId) && !userId) throw new Error("Viewer required for a personal feed.");
  const group = following && userId
    ? await followedCreators(userId, creatorBatchSize, afterProfile)
    : undefined;
  const creators = orbitId && userId ? await orbitMembers(userId, orbitId) : group?.profileIds;
  const partitions = creators?.map(id => `PROFILE#${id}`) ?? feedPartitions;
  const index = creators ? "GSI1" : "GSI2";
  const sk = `${index}SK`;
  const buckets = await Promise.all(partitions.map(async partition => {
    const page = await documentClient.send(new QueryCommand({
      TableName: requireEnv("POSTS_TABLE_NAME"),
      IndexName: index,
      KeyConditionExpression: `${index}PK = :partition` + (before ? ` AND ${sk} < :before` : ""),
      ExpressionAttributeValues: {
        ":partition": partition,
        ...(before ? { ":before": before } : {})
      },
      ProjectionExpression: `PK, ${sk}`,
      ScanIndexForward: false,
      Limit: limit + 1
    }));
    return {
      candidates: (page.Items ?? []).map(item => ({
        PK: String(item.PK),
        sort: String(item[sk]),
        partition
      })),
      lastRead: page.LastEvaluatedKey?.[sk] as string | undefined
    };
  }));
  // If DynamoDB stops a partition at its 1 MB boundary, older values in that
  // partition are still unknown. Don't advance other partitions past it.
  const boundary = buckets.reduce((latest, bucket) =>
    bucket.lastRead && bucket.lastRead > latest ? bucket.lastRead : latest, "");
  const merged = buckets.flatMap(bucket => bucket.candidates)
    .filter(candidate => candidate.sort >= boundary)
    .sort((a, b) => a.sort === b.sort ? 0 : a.sort > b.sort ? -1 : 1);
  const candidates = merged.slice(0, limit);
  const more = merged.length > limit || Boolean(boundary);
  let nextCursor: string | undefined;
  if (more && candidates.length) {
    nextCursor = encodeCursor({ following, afterProfile, orbitId, before: candidates.at(-1)!.sort });
  } else if (group?.nextCursor) {
    nextCursor = encodeCursor({ following, afterProfile: group.nextCursor });
  }
  return { candidates, nextCursor };
}
