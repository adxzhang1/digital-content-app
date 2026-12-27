import { QueryCommand, type QueryCommandOutput } from "@aws-sdk/lib-dynamodb";
import { documentClient } from "../lib/dynamodb.js";
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2
} from "aws-lambda";
import { requireEnv } from "../lib/env.js";
import { json } from "../lib/http.js";
import { getMediaSigningConfig } from "../lib/media-config.js";
import { getProfileByUsername, toProfileResponse } from "../lib/profiles.js";

const profilesTableName = requireEnv("PROFILES_TABLE_NAME");

export async function handler(
  event: APIGatewayProxyEventV2
): Promise<APIGatewayProxyStructuredResultV2> {
  const username = event.pathParameters?.username?.trim().toLowerCase();

  if (!username) {
    return json(400, {
      code: "USERNAME_REQUIRED",
      message: "Username is required."
    });
  }

  const profile = await getProfileByUsername(profilesTableName, username);

  if (!profile) {
    return json(404, {
      code: "PROFILE_NOT_FOUND",
      message: "Profile not found."
    });
  }

  // Include legacy posts without walking an entire creator's history on every
  // profile view. A truncated count is a lower bound, displayed with a "+".
  const limit = 100;
  let posts = 0;
  let likes = 0;
  let cursor: QueryCommandOutput["LastEvaluatedKey"];
  let partial = false;
  // DynamoDB can stop at 1 MB before hitting the item limit.
  for (let page = 0; page < 2; page++) {
    const result: QueryCommandOutput = await documentClient.send(new QueryCommand({
      TableName: requireEnv("POSTS_TABLE_NAME"),
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :profile",
      ExpressionAttributeValues: { ":profile": `PROFILE#${profile.profileId}` },
      ProjectionExpression: "likeCount",
      ScanIndexForward: false,
      ExclusiveStartKey: cursor,
      Limit: limit + 1 - posts
    }));
    const items = result.Items ?? [];
    cursor = result.LastEvaluatedKey;
    partial = posts + items.length > limit || Boolean(cursor);
    for (const item of items.slice(0, limit - posts)) {
      posts++;
      likes += Number(item.likeCount ?? 0);
    }
    if (!cursor || posts === limit) break;
  }

  return json(200, {
    profile: {
      ...await toProfileResponse(profile, getMediaSigningConfig()),
      counts: {
        posts,
        likes: likes.toLocaleString("en"),
        ...(partial && { partial: true })
      }
    }
  });
}
