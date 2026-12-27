import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { DeleteCommand, GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { authErrorResponse, requireOnboardedUser } from "../lib/auth.js";
import { documentClient } from "../lib/dynamodb.js";
import { requireEnv } from "../lib/env.js";
import { json, parseJsonBody } from "../lib/http.js";
import { canViewPost } from "../lib/post-access.js";
import { getProfileById } from "../lib/profiles.js";
import { reportReason } from "../lib/reports.js";
import { changeComment, reportComment, reportPost } from "../lib/social-mutations.js";
import { listComments, listSaved } from "../lib/social-queries.js";

const TableName = requireEnv("POSTS_TABLE_NAME");
const validId = /^[A-Za-z0-9_-]{1,100}$/;
const comment = z.object({
  body: z.string().trim().min(1).max(500),
  requestId: z.uuidv4().optional()
});
const report = z.object({ reason: reportReason });
const postReportInput = report.extend({ target: z.enum(["post", "preview"]).optional() });

export async function handler(
  event: APIGatewayProxyEventV2
): Promise<APIGatewayProxyStructuredResultV2> {
  let viewer;
  try {
    viewer = requireOnboardedUser(event);
  } catch (error) {
    const response = authErrorResponse(error);
    if (response) return response;
    throw error;
  }

  const cursor = event.queryStringParameters?.cursor;
  if (cursor !== undefined && !validId.test(cursor)) {
    return json(400, { message: "Invalid page cursor." });
  }
  if (event.routeKey === "GET /me/saved") {
    return json(200, await listSaved(viewer, cursor));
  }

  const { postId, commentId } = event.pathParameters ?? {};
  if (!postId || !validId.test(postId)) return json(400, { message: "Invalid post ID." });
  const deleting = event.routeKey === "DELETE /posts/{postId}/comments/{commentId}";
  if (deleting && (!commentId || !validId.test(commentId))) {
    return json(400, { message: "Invalid comment ID." });
  }
  const savedKey = { PK: "USER#" + viewer.userId, SK: "SAVED#" + postId };

  // These operations reveal only the viewer's own pointer and must still
  // work if a saved post has since become unavailable.
  if (event.routeKey === "GET /posts/{postId}/saved") {
    const { Item } = await documentClient.send(new GetCommand({
      TableName, Key: savedKey, ConsistentRead: true
    }));
    return json(200, { saved: Boolean(Item) });
  }
  if (event.routeKey === "DELETE /posts/{postId}/saved") {
    await documentClient.send(new DeleteCommand({ TableName, Key: savedKey }));
    return json(200, { saved: false });
  }

  let body: unknown;
  try {
    body = parseJsonBody(event);
  } catch {
    return json(400, { message: "Expected a JSON body." });
  }
  const postReport = event.routeKey === "POST /posts/{postId}/reports";
  const { Item: post } = await documentClient.send(new GetCommand({
    TableName, Key: { PK: "POST#" + postId, SK: "METADATA" }, ConsistentRead: true,
    ...(postReport && {
      ProjectionExpression: "postId, profileId, #status, #visibility, publicPreview",
      ExpressionAttributeNames: { "#status": "status", "#visibility": "visibility" }
    })
  }));
  // The transaction independently enforces authorship or post ownership.
  // A former member with both IDs may withdraw their own comment without
  // regaining read access or learning whether another user's comment exists.
  if (deleting && commentId) {
    if (post?.status !== "READY") return json(404, { message: "Post or comment unavailable." });
    return changeComment(viewer, post, { add: false, commentId });
  }
  // A public preview only authorizes reporting the preview. Keep that path
  // separate from all content, bookmark and comment access checks below.
  if (postReport) {
    const parsed = postReportInput.safeParse(body);
    if (!parsed.success) return json(400, { message: "Choose a valid report target and reason." });
    if (post?.status !== "READY" || post.postId !== postId || typeof post.profileId !== "string") {
      return json(404, { message: "Post unavailable." });
    }
    return reportPost(viewer, post, parsed.data.reason, parsed.data.target);
  }
  if (!post || post.status !== "READY" || !(await canViewPost(viewer, post)) ||
      !await getProfileById(requireEnv("PROFILES_TABLE_NAME"), post.profileId)) {
    return json(404, { message: "Post unavailable." });
  }

  switch (event.routeKey) {
    case "PUT /posts/{postId}/saved":
      await documentClient.send(new PutCommand({ TableName, Item: { ...savedKey, postId } }));
      return json(200, { saved: true });
    case "GET /posts/{postId}/comments":
      return json(200, await listComments(viewer, post, cursor));
    case "POST /posts/{postId}/comments": {
      const parsed = comment.safeParse(body);
      if (!parsed.success) return json(400, { message: "Enter a comment of 1 to 500 characters." });
      return changeComment(viewer, post, { add: true, ...parsed.data });
    }
    case "POST /posts/{postId}/comments/{commentId}/reports": {
      const parsed = report.safeParse(body);
      if (!parsed.success) return json(400, { message: "Choose a reason for your report." });
      if (!commentId || !validId.test(commentId)) return json(400, { message: "Invalid comment ID." });
      return reportComment(viewer, post, commentId, parsed.data.reason);
    }
    default:
      return json(404, { message: "Unknown route." });
  }
}
