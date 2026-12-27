import assert from "node:assert/strict";
import { BatchGetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { feedIndexKeys, feedPartitions } from "../src/lib/feed-index.js";

export const profileCount = 100_000;
export const postsPerProfile = 12;
export const followCount = 48;
const newest = Date.UTC(2026, 11, 1);
const uuid = (id: number) => "019ab007-2be8-7123-8456-" + String(id).padStart(12, "0");
export const profileId = (index: number) => "p_" + uuid(index);
export const postId = (rank: number) => "post_" + uuid(rank);
const idNumber = (key: string) => Number(key.slice(-12));
const timestamp = (rank: number) => new Date(newest - rank * 1000).toISOString();
const sortKey = (rank: number) => `POST#${timestamp(rank)}#${postId(rank)}`;
const audiences = ["PUBLIC", "PUBLIC", "PUBLIC", "PUBLIC", "FOLLOWERS", "FOLLOWERS", "MEMBERS", "MEMBERS"];
export const visibility = (rank: number) => audiences[rank % audiences.length];

// Store only integer ranks for timeline indexes. Materialize full rows on
// demand, keeping the dataset deterministic without allocating 1.2M objects.
function metadata(rank: number) {
  const post = {
    profileId: profileId(rank % profileCount), postId: postId(rank),
    createdAt: timestamp(rank), visibility: visibility(rank)
  };
  const path = `posts/processed/${post.profileId}/${post.postId}`;
  const video = rank % 4 === 2;
  const media = {
    mediaId: "m_" + uuid(rank), position: 0, width: 720, height: 1280,
    originalKey: "private-original", type: video ? "VIDEO" : "IMAGE"
  };
  return {
    ...post, ...feedIndexKeys(post), status: "READY",
    GSI1PK: "PROFILE#" + post.profileId, GSI1SK: sortKey(rank),
    caption: "Synthetic caption " + rank, likeCount: 7, commentCount: 3,
    media: video ? [{
      ...media, thumbnailKey: path + "/poster.jpg", hlsPrefix: path + "/hls",
      playlistKey: path + "/hls/master.m3u8"
    }] : Array.from({ length: rank % 4 === 1 ? 3 : 1 }, (_, position) => ({
      ...media, position, mediaId: media.mediaId + position,
      processedKey: `${path}/${position}.jpg`
    }))
  };
}

function lookup(table: string, PK: string, SK: string) {
  if (table === "profiles") {
    const id = idNumber(PK);
    return {
      profileId: profileId(id), userId: "owner-" + id, username: "creator-" + id,
      displayName: "Creator " + id, bio: "Synthetic creator",
      image: { imageId: "im-" + id, thumbnail: { key: `avatars/${id}.webp`, width: 96, height: 96 } }
    };
  }
  if (table === "posts") {
    if (SK === "METADATA") return metadata(idNumber(PK));
    if (SK === "LIKE#viewer") return idNumber(PK) % 3 === 0 ? {} : undefined;
    assert.ok(PK === "USER#viewer" && SK.startsWith("SAVED#"));
    return idNumber(SK) % 5 === 0 ? {} : undefined;
  }
  assert.ok(table === "subscriptions" && PK === "USER#viewer");
  const id = idNumber(SK);
  if (id >= followCount) return;
  if (SK.startsWith("SUBSCRIPTION#")) return { status: "ACTIVE" };
  assert.ok(SK.startsWith("MEMBERSHIP#test#"));
  if (id % 8 === 6) return {
    provider: "stripe", mode: "test", paymentVerified: true, status: "active",
    subscriptionId: "sub_local", currentPeriodEnd: Math.floor(Date.now() / 1000) + 86400
  };
}

// Descending index. Resume strictly after the prior sort key, even if that
// key was emitted by another partition.
function seek(ranks: number[], before?: string) {
  if (!before) return 0;
  let lo = 0;
  let hi = ranks.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sortKey(ranks[mid]) < before) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

export class SyntheticStore {
  private readonly shards = new Map(feedPartitions.map(key => [key, [] as number[]]));
  private readonly follows = Array.from({ length: followCount }, (_, i) => ({
    PK: "USER#viewer", SK: "SUBSCRIPTION#" + profileId(i), status: "ACTIVE"
  }));
  counts = { queries: 0, rows: 0, batches: 0, keys: 0 };

  constructor() {
    for (let rank = 0; rank < profileCount * postsPerProfile; rank++) {
      const key = feedIndexKeys({
        postId: postId(rank), createdAt: timestamp(rank), visibility: visibility(rank)
      })!;
      this.shards.get(key.GSI2PK)!.push(rank);
    }
  }

  private query({ input }: QueryCommand) {
    const { TableName, IndexName, Limit, ExclusiveStartKey, ExpressionAttributeValues: values } = input;
    assert.ok(values && Limit && Limit > 0 && Limit <= 13);
    if (TableName === "subscriptions") {
      assert.equal(values[":user"], "USER#viewer");
      assert.equal(values[":prefix"], "SUBSCRIPTION#");
      const start = ExclusiveStartKey ? idNumber(ExclusiveStartKey.SK) + 1 : 0;
      return this.follows.slice(start, start + Limit);
    }
    assert.equal(TableName, "posts");
    assert.equal(input.ScanIndexForward, false);
    assert.ok(IndexName === "GSI1" || IndexName === "GSI2");
    const partition = values[":partition"];
    const ranks = IndexName === "GSI2" ? this.shards.get(partition)! :
      Array.from({ length: postsPerProfile }, (_, i) => i * profileCount + idNumber(partition));
    const start = seek(ranks, values[":before"]);
    return ranks.slice(start, start + Limit).map(rank => ({
      PK: "POST#" + postId(rank), [IndexName + "SK"]: sortKey(rank)
    }));
  }

  send(command: unknown) {
    if (command instanceof QueryCommand) {
      const Items = this.query(command);
      this.counts.queries++;
      this.counts.rows += Items.length;
      const LastEvaluatedKey = Items.length === command.input.Limit ? Items.at(-1) : undefined;
      return { Items, LastEvaluatedKey };
    }
    // Reject scans, writes, unbounded requests and any other unexpected call.
    assert.ok(command instanceof BatchGetCommand);
    const requests = Object.entries(command.input.RequestItems!);
    assert.equal(requests.length, 1);
    const [[table, request]] = requests;
    assert.equal(request.ConsistentRead, true);
    const keys = request.Keys!;
    assert.ok(keys.length > 0 && keys.length <= 100);
    this.counts.batches++;
    this.counts.keys += keys.length;
    const items = keys.flatMap(({ PK, SK }) => {
      const item = lookup(table, PK, SK);
      return item ? [{ PK, SK, ...item }] : [];
    });
    // BatchGetItem is unordered. Always reverse to catch accidental reliance
    // on result ordering.
    return { Responses: { [table]: items.reverse() } };
  }
}
