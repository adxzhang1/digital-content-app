export type Target = "post" | "preview" | "comment";
export type Reason = "spam" | "harassment" | "unsafe" | "rights" | "other";
export type Action = "resolve" | "hide-post" | "clear-preview" | "remove-comment" | "restore-post";
export type Rationale = Reason | "no-violation" | "duplicate" | "unavailable" | "appeal" | "mistake";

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
export type Review = Subject & {
  reviewToken: string;
  status: "READY" | "HIDDEN" | "DELETED" | "MISSING";
  visibility?: "PUBLIC" | "FOLLOWERS" | "MEMBERS" | "SIGNED_IN";
  author?: string;
  publicPreview?: string;
  caption?: string;
  comment?: string;
  canShowMedia: boolean;
  media?: { type: "IMAGE" | "VIDEO"; url?: string; hlsUrl?: string }[];
  actions: Action[];
};

export type ReportFilter = { reason?: Reason; target?: Target };
export type Reports = { reports: Report[]; nextCursor?: string };
export type Decisions = { decisions: Decision[]; nextCursor?: string };
