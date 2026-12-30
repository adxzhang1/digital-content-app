import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { z } from "zod";
import { activityIdPattern } from "../lib/activity.js";
import { activityPage, markActivityRead } from "../lib/activity-inbox.js";
import { authErrorResponse, requireOnboardedUser } from "../lib/auth.js";
import { json, parseJsonBody } from "../lib/http.js";
import { requireEnv } from "../lib/env.js";
import { noticePage } from "../lib/moderation-notice.js";

const readRequest = z.strictObject({ throughId: z.string().regex(activityIdPattern) });

async function activity(event: APIGatewayProxyEventV2) {
  const viewer = requireOnboardedUser(event);

  if (event.routeKey === "GET /me/activity") {
    const cursor = event.queryStringParameters?.cursor;
    if (cursor !== undefined && !activityIdPattern.test(cursor)) {
      return json(400, { message: "Invalid activity cursor." });
    }
    const notices = event.queryStringParameters?.notices;
    if (notices === "only") {
      return json(200, await noticePage(requireEnv("POSTS_TABLE_NAME"), viewer.profileId, cursor));
    }
    return json(200, await activityPage(viewer.profileId, cursor, notices === "1"));
  }

  if (event.routeKey !== "PUT /me/activity/read") return json(404, { message: "Unknown route." });
  let body: unknown;
  try {
    body = parseJsonBody(event);
  } catch {
    return json(400, { message: "Expected a JSON body." });
  }
  const parsed = readRequest.safeParse(body);
  if (!parsed.success) return json(400, { message: "Provide a valid activity ID." });
  const throughId = await markActivityRead(viewer.profileId, parsed.data.throughId);
  return throughId
    ? json(200, { throughId })
    : json(404, { message: "Activity unavailable." });
}

export async function handler(
  event: APIGatewayProxyEventV2
): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    return await activity(event);
  } catch (error) {
    const response = authErrorResponse(error);
    if (response) return response;
    console.error("Activity unavailable", event.requestContext.requestId,
      error instanceof Error ? error.name : "Unknown");
    return json(503, { message: "Activity is temporarily unavailable. Try again." });
  }
}
