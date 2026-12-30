import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mock } from "node:test";
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { BatchGetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "../src/lib/dynamodb.js";
import { feedIndexKeys, feedPartitions } from "../src/lib/feed-index.js";

export const profileCount = 100_000;
export const postsPerProfile = 12;
export const followCount = 48;
const newest = Date.UTC(2026, 11, 1);
const uuid = (id: number) => "019ab007-2be8-7123-8456-" + String(id).padStart(12, "0");
export const profileId = (index: number) => "p_" + uuid(index);
export const postId = (rank: number) => "post_" + uuid(rank);
export const idNumber = (key: string) => Number(key.slice(-12));
const timestamp = (rank: number) => new Date(newest - rank * 1000).toISOString();
const sortKey = (rank: number) => `POST#${timestamp(rank)}#${postId(rank)}`;
const audiences = ["PUBLIC", "PUBLIC", "PUBLIC", "PUBLIC", "FOLLOWERS", "FOLLOWERS", "MEMBERS", "MEMBERS"];
export const visibility = (rank: number) => audiences[rank % audiences.length];

// Store only integer ranks for timeline indexes. Materialize full rows on
// demand, keeping the dataset deterministic without allocating 1.2M objects.
type Population = {
  authors: Uint32Array; // newest post first
  legacy: ReadonlySet<number>; // authors with no discovery consent on past posts
};

function metadata(rank: number, population?: Population) {
  const author = population ? population.authors[rank] : rank % profileCount;
  const post = {
    profileId: profileId(author), postId: postId(rank),
    createdAt: timestamp(rank), visibility: population?.legacy.has(author) ? undefined : visibility(rank)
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

function lookup(table: string, PK: string, SK: string, follows: Set<number>, population?: Population) {
  if (table === "profiles") {
    const id = idNumber(PK);
    return {
      profileId: profileId(id), userId: "owner-" + id, username: "creator-" + id,
      displayName: "Creator " + id, bio: "Synthetic creator",
      image: { imageId: "im-" + id, thumbnail: { key: `avatars/${id}.webp`, width: 96, height: 96 } }
    };
  }
  if (table === "posts") {
    if (SK === "METADATA") return metadata(idNumber(PK), population);
    if (SK === "LIKE#viewer") return idNumber(PK) % 3 === 0 ? {} : undefined;
    assert.ok(PK === "USER#viewer" && SK.startsWith("SAVED#"));
    return idNumber(SK) % 5 === 0 ? {} : undefined;
  }
  assert.ok(table === "subscriptions" && PK === "USER#viewer");
  const id = idNumber(SK);
  if (!follows.has(id)) return;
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
  private readonly timelines = new Map<number, number[]>();
  private follows = new Set(Array.from({ length: followCount }, (_, i) => i));
  counts = { queries: 0, rows: 0, indexRows: 0, batches: 0, keys: 0 };

  constructor(private readonly population?: Population) {
    const count = population?.authors.length ?? profileCount * postsPerProfile;
    for (let rank = 0; rank < count; rank++) {
      if (population) {
        const author = population.authors[rank];
        const timeline = this.timelines.get(author);
        if (timeline) timeline.push(rank);
        else this.timelines.set(author, [rank]);
        if (population.legacy.has(author)) continue;
      }
      const key = feedIndexKeys({
        postId: postId(rank), createdAt: timestamp(rank), visibility: visibility(rank)
      })!;
      this.shards.get(key.GSI2PK)!.push(rank);
    }
  }

  follow(ids: number[]) {
    this.follows = new Set(ids.toSorted((a, b) => a - b));
  }

  resetCounts() {
    this.counts = { queries: 0, rows: 0, indexRows: 0, batches: 0, keys: 0 };
  }

  private query({ input }: QueryCommand) {
    const { TableName, IndexName, Limit, ExclusiveStartKey, ExpressionAttributeValues: values } = input;
    assert.ok(values && Limit && Limit > 0 && Limit <= 13);
    if (TableName === "subscriptions") {
      assert.equal(values[":user"], "USER#viewer");
      assert.equal(values[":prefix"], "SUBSCRIPTION#");
      assert.equal(input.ConsistentRead, true);
      const after = ExclusiveStartKey ? idNumber(ExclusiveStartKey.SK) : -1;
      return [...this.follows].filter(id => id > after).slice(0, Limit).map(id => ({
        PK: "USER#viewer", SK: "SUBSCRIPTION#" + profileId(id), status: "ACTIVE"
      }));
    }
    assert.equal(TableName, "posts");
    assert.equal(input.ScanIndexForward, false);
    assert.ok(IndexName === "GSI1" || IndexName === "GSI2");
    const partition = values[":partition"];
    const ranks = IndexName === "GSI2" ? this.shards.get(partition)! :
      this.population ? this.timelines.get(idNumber(partition)) ?? [] :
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
      if (command.input.IndexName) this.counts.indexRows += Items.length;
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
      const item = lookup(table, PK, SK, this.follows, this.population);
      return item ? [{ PK, SK, ...item }] : [];
    });
    // BatchGetItem is unordered. Always reverse to catch accidental reliance
    // on result ordering.
    return { Responses: { [table]: items.reverse() } };
  }
}

export function mockDiscoveryClients(store: SyntheticStore) {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ format: "pem", type: "pkcs8" });
  Object.assign(process.env, {
    POSTS_TABLE_NAME: "posts", PROFILES_TABLE_NAME: "profiles",
    SUBSCRIPTIONS_TABLE_NAME: "subscriptions", STRIPE_MODE: "test",
    MEDIA_BASE_URL: "https://cdn.invalid", MEDIA_SIGNING_KEY_PAIR_ID: "fixture",
    MEDIA_SIGNING_PRIVATE_KEY_PARAMETER_NAME: "synthetic"
  });
  // Intercept before either SDK can send a request or resolve credentials.
  const reads = mock.method(documentClient, "send", async (command: unknown) => store.send(command));
  const parameters = mock.method(SSMClient.prototype, "send", async (command: unknown) => {
    assert.ok(command instanceof GetParameterCommand && command.input.Name === "synthetic");
    return { Parameter: { Value: pem } };
  });
  return { reads, parameters };
}
