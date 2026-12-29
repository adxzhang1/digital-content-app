import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { requireOnboardedUser, withAuthErrors } from "../lib/auth.js";
import { documentClient } from "../lib/dynamodb.js";
import { requireEnv } from "../lib/env.js";
import { json } from "../lib/http.js";

const postsTableName = requireEnv("POSTS_TABLE_NAME");

export const handler = withAuthErrors(async event => {
  const authenticatedUser = requireOnboardedUser(event);

  const postId = event.pathParameters?.postId;

  if (!postId) {
    return json(400, {
      code: "POST_ID_REQUIRED",
      message: "Post id is required."
    });
  }

  const result = await documentClient.send(
    new GetCommand({
      TableName: postsTableName,
      ConsistentRead: true,
      Key: {
        PK: `POST#${postId}`,
        SK: "METADATA"
      }
    })
  );

  if (!result.Item || result.Item.profileId !== authenticatedUser.profileId ||
      (result.Item.status === "UPLOADING" && result.Item.expiresAt <= Date.now() / 1000)) {
    return json(404, {
      code: "POST_NOT_FOUND",
      message: "Post not found."
    });
  }

  return json(200, {
    post: {
      postId: result.Item.postId,
      profileId: result.Item.profileId,
      status: result.Item.status,
      createdAt: result.Item.createdAt,
      updatedAt: result.Item.updatedAt
    }
  });
});
