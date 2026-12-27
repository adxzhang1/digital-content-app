import { TransactGetCommand } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "./dynamodb.js";

export function reactionKeys(postId: string, userId: string) {
  return {
    metadata: { PK: `POST#${postId}`, SK: "METADATA" },
    reaction: { PK: `POST#${postId}`, SK: `LIKE#${userId}` }
  };
}

// Read the heart and the counter from the same snapshot.
export async function readViewerPost(table: string, postId: string, userId: string) {
  const keys = reactionKeys(postId, userId);
  const { Responses } = await documentClient.send(new TransactGetCommand({
    TransactItems: [keys.metadata, keys.reaction].map(Key => ({
      Get: { TableName: table, Key }
    }))
  }));
  const marker = Responses?.[1].Item;
  return { post: Responses?.[0].Item, liked: Boolean(marker), activityId: marker?.activityId };
}
