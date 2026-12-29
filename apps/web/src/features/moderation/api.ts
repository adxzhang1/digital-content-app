import { getCurrentIdToken } from "@/lib/auth-client";
import { publicConfig } from "@/lib/config";
import { firebaseAuth } from "@/lib/firebase";
import type { Action, Decision, Decisions, Rationale, ReportFilter, Reports, Review, ReviewSource } from "@digital-content/core/moderation";

export class ReviewError extends Error {
  constructor(readonly status: number) {
    super("Could not complete the moderation request.");
  }
}

// Keep content and expiring references out of the app query cache, browser
// history and offline mutation queues. A write is never retried here.
async function request<T>(uid: string, signal: AbortSignal, path: string, input?: object): Promise<T> {
  const checkSession = () => {
    signal.throwIfAborted();
    if (firebaseAuth.currentUser?.uid !== uid) throw new ReviewError(401);
  };
  checkSession();
  if (!navigator.onLine) throw new ReviewError(0);
  const token = await getCurrentIdToken(false, uid);
  checkSession();
  const response = await fetch(publicConfig.apiBaseUrl + "/moderation/" + path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
    method: input ? "POST" : "GET",
    headers: {
      authorization: "Bearer " + token,
      ...(input && { "content-type": "application/json" }),
    },
    ...(input && { body: JSON.stringify(input) }),
  });
  if (!response.ok) throw new ReviewError(response.status);
  const data = await response.json();
  checkSession();
  return data as T;
}

export type View = "reports" | "decisions";

export function loadPage(
  uid: string, signal: AbortSignal, view: View, filter: ReportFilter, cursor?: string, caseId?: string,
) {
  if (view === "decisions" && caseId) {
    return request<Decisions>(uid, signal, "review", { lookupCaseId: caseId });
  }
  const params = new URLSearchParams({ ...(view === "reports" && filter), ...(cursor && { cursor }) });
  const path = view + (params.size ? "?" + params : "");
  return request<Reports | Decisions>(uid, signal, path);
}

export function inspectReport(
  uid: string, signal: AbortSignal, source: ReviewSource, withMedia: boolean,
) {
  return request<Review>(uid, signal, "review", {
    ...source, ...(withMedia && { includeMedia: true }),
  });
}

export async function saveDecision(
  uid: string, signal: AbortSignal, reviewToken: string, action: Action, rationale: Rationale,
) {
  const result = await request<{ decision: Decision }>(uid, signal, "decisions", {
    reviewToken, action, rationale, confirm: true,
  });
  if (!result.decision?.caseId || result.decision.action !== action) throw new ReviewError(502);
  return result.decision;
}
