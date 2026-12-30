import { reportReasons } from "@digital-content/core/moderation";
import { z } from "zod";

export const reportReason = z.enum(reportReasons);
export const openReports = "MODERATION#OPEN";
export const closedReports = "MODERATION#CLOSED";
export const caseKey = (caseId: string) => ({ PK: closedReports, SK: "REVIEW#" + caseId });

export function reportKey(postId: string, reporterId: string, commentId?: string) {
  const target = "POST#" + postId + (commentId ? "#COMMENT#" + commentId : "");
  return { PK: openReports, SK: target + "#USER#" + reporterId };
}
