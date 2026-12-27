import { z } from "zod";

export const reportReason = z.enum(["spam", "harassment", "unsafe", "rights", "other"]);
export const openReports = "MODERATION#OPEN";
export const closedReports = "MODERATION#CLOSED";
export const caseKey = (caseId: string) => ({ PK: closedReports, SK: "REVIEW#" + caseId });

export function reportKey(postId: string, reporterId: string, commentId?: string) {
  const target = "POST#" + postId + (commentId ? "#COMMENT#" + commentId : "");
  return { PK: openReports, SK: target + "#USER#" + reporterId };
}
