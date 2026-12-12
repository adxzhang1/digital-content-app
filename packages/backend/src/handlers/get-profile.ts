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

  // Only published posts are indexed. Include posts created before counters existed.
  let posts = 0;
  let likes = 0;
  let cursor: QueryCommandOutput["LastEvaluatedKey"];
  do {
    const page: QueryCommandOutput = await documentClient.send(new QueryCommand({
      TableName: requireEnv("POSTS_TABLE_NAME"),
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :profile",
      ExpressionAttributeValues: { ":profile": `PROFILE#${profile.profileId}` },
      ProjectionExpression: "likeCount",
      ExclusiveStartKey: cursor
    }));
    for (const item of page.Items ?? []) {
      posts++;
      likes += Number(item.likeCount ?? 0);
    }
    cursor = page.LastEvaluatedKey;
  } while (cursor);

  return json(200, {
    profile: {
      ...await toProfileResponse(profile, getMediaSigningConfig()),
      counts: { posts, likes: likes.toLocaleString("en") }
    }
  });
}
