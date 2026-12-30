import type { PostVisibility } from "./posts.js";

// Public API values only. The server determines which actions a reviewer can take.
export const reportTargets = ["post", "comment", "preview"] as const;
export const reportReasons = ["spam", "harassment", "unsafe", "rights", "other"] as const;
export const decisionActions = ["resolve", "hide-post", "remove-comment", "clear-preview", "restore-post"] as const;
export const decisionReasons = [...reportReasons, "no-violation", "unavailable", "duplicate", "appeal", "mistake"] as const;
export type Target = typeof reportTargets[number];
export type Reason = typeof reportReasons[number];
export type Action = typeof decisionActions[number];
export type Rationale = typeof decisionReasons[number];

type Subject = {
  target: Target;
  reason: Reason;
  reportedAt: string;
  postId: string;
  commentId?: string;
  legacy?: boolean;
};

export type Report = Subject & { reportToken: string };
export type Decision = Subject & {
  caseId: string;
  action: Action;
  rationale: Rationale;
  decidedAt: string;
  restoredByCaseId?: string;
  sourceCaseId?: string;
  unavailable?: true;
};
export type ReviewSource = { reportToken: string } | { caseId: string };
export type ReviewMediaItem = { type: "IMAGE" | "VIDEO"; url?: string; hlsUrl?: string };
export type Review = Subject & {
  reviewToken: string;
  status: "READY" | "HIDDEN" | "DELETED" | "MISSING";
  visibility?: PostVisibility;
  author?: string;
  publicPreview?: string;
  caption?: string;
  comment?: string;
  canShowMedia: boolean;
  media?: ReviewMediaItem[];
  actions: Action[];
};

export type ReportFilter = { reason?: Reason; target?: Target };
export type Reports = { reports: Report[]; nextCursor?: string };
export type Decisions = { decisions: Decision[]; nextCursor?: string };
