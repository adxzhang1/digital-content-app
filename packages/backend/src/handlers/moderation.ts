import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { authErrorResponse } from "../lib/auth.js";
import { requireEnv } from "../lib/env.js";
import { json, parseJsonBody } from "../lib/http.js";
import { decisionRequest, decide } from "../lib/moderation-decision.js";
import { historyQuery, inboxQuery, listDecisions, listReports } from "../lib/moderation-queue.js";
import { caseLookup, findCase, inspect, reviewRequest } from "../lib/moderation-review.js";
import { requireModerator } from "../lib/moderator.js";
import { StaleReview } from "../lib/review-reference.js";

const invalid = () => json(400, { code: "INVALID_REVIEW", message: "Check the review request." });
const conflict = () => json(409, {
  code: "STALE_REVIEW", message: "The review changed or expired. Refresh the queue before continuing."
});

export async function handler(event: APIGatewayProxyEventV2) {
  try {
    const mod = await requireModerator(event);
    const table = requireEnv("POSTS_TABLE_NAME");
    const params = event.queryStringParameters ?? {};
    if (event.routeKey === "GET /moderation/reports") {
      const query = inboxQuery.safeParse(params);
      return query.success ? json(200, await listReports(table, mod, query.data)) : invalid();
    }
    if (event.routeKey === "GET /moderation/decisions") {
      const query = historyQuery.safeParse(params);
      return query.success ? json(200, await listDecisions(table, mod, query.data)) : invalid();
    }
    if (Object.keys(params).length || event.isBase64Encoded || (event.body?.length ?? 0) > 8192) return invalid();
    let body: unknown;
    try { body = parseJsonBody(event); } catch { return invalid(); }
    if (event.routeKey === "POST /moderation/review") {
      const lookup = caseLookup.safeParse(body);
      if (lookup.success) return json(200, await findCase(table, mod, lookup.data.lookupCaseId));
      const input = reviewRequest.safeParse(body);
      return input.success ? json(200, await inspect(table, mod, input.data)) : invalid();
    }
    if (event.routeKey === "POST /moderation/decisions") {
      const input = decisionRequest.safeParse(body);
      return input.success ? json(200, await decide(table, mod, input.data)) : invalid();
    }
    return json(404, { message: "Unknown moderation route." });
  } catch (error) {
    if (error instanceof StaleReview) return conflict();
    if (error instanceof TransactionCanceledException) {
      const failures = error.CancellationReasons ?? [];
      if (failures.slice(0, 2).some(item => item.Code === "ConditionalCheckFailed")) {
        return json(403, { code: "MODERATOR_REQUIRED", message: "Moderator access is required." });
      }
      if (failures.some(item => ["TransactionConflict", "ConditionalCheckFailed"].includes(item.Code ?? ""))) {
        return conflict();
      }
    }
    // Logs, API error messages and traces must not contain decision
    // payloads, reporter keys, grants, content or signed links.
    return authErrorResponse(error) ?? json(503, {
      code: "MODERATION_UNAVAILABLE", message: "Moderation is temporarily unavailable."
    });
  }
}
