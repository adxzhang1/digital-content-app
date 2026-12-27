// Stable shard count. A read merges a bounded number of individually ordered
// queries, avoiding one hot partition for all creators' writes.
export const feedPartitions = ["FEED#0", "FEED#1", "FEED#2", "FEED#3"];

export function feedIndexKeys(post: Record<string, unknown>) {
  const { visibility, createdAt, postId } = post;
  // Missing visibility means an older upload with no consent to discovery.
  if (
    (visibility !== "PUBLIC" && visibility !== "FOLLOWERS" && visibility !== "MEMBERS") ||
    typeof createdAt !== "string" ||
    typeof postId !== "string"
  ) return undefined;

  let hash = 0;
  for (const character of postId) hash = (31 * hash + character.charCodeAt(0)) >>> 0;
  return {
    GSI2PK: feedPartitions[hash % feedPartitions.length],
    GSI2SK: `POST#${createdAt}#${postId}`
  };
}
