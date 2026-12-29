import { GetCommand } from "@aws-sdk/lib-dynamodb";
import type { Decisions, Review } from "@digital-content/core/moderation";
import { z } from "zod";
import { documentClient } from "./dynamodb.js";
import { requireEnv } from "./env.js";
import { readTarget, type Reviewed } from "./moderation.js";
import { reviewAssets, signReviewMedia } from "./moderation-media.js";
import {
  action, currentReport, eligibleDecisions, hiddenCase, selection, subject, token
} from "./moderation-queue.js";
import type { Moderator } from "./moderator.js";
import { visibilityOf } from "./post-visibility.js";
import { getProfileById } from "./profiles.js";
import { publicPreviewOf } from "./public-preview.js";
import { caseKey } from "./reports.js";
import { readReference, reference, revision, StaleReview } from "./review-reference.js";

const caseId = z.uuidv7();
export const caseLookup = z.strictObject({ lookupCaseId: caseId });

// An appeal reference locates the same metadata the reviewer could see in
// history. Opening the content still requires a separate, eligible review.
export async function findCase(table: string, mod: Moderator, id: string): Promise<Decisions> {
  const { Item } = await documentClient.send(new GetCommand({
    TableName: table, Key: caseKey(id), ConsistentRead: true
  }));
  const decisions = Item?.caseId === id ? await eligibleDecisions(table, mod, [Item]) : [];
  return { decisions };
}

const media = { includeMedia: z.boolean().optional() };
export const reviewRequest = z.union([
  z.strictObject({ reportToken: token, ...media }),
  z.strictObject({ caseId, ...media })
]);
const source = z.union([selection, z.object({ caseId })]);
export const snapshot = z.object({
  source, version: z.string(), withMedia: z.boolean()
});

function contentVersion({ post, comment }: Reviewed) {
  return revision([
    post?.postId, post?.profileId, post?.status, post?.version, post?.createdAt,
    post?.visibility, post?.publicPreview, post?.caption,
    post?.media && reviewAssets(post),
    comment?.commentId, comment?.profileId, comment?.createdAt, comment?.body
  ]);
}

// Every source comes either from an opaque inbox reference or from an
// existing, reversible hide decision. A post ID alone never authorizes a read.
export async function loadReview(
  table: string, mod: Moderator, selected: z.infer<typeof source>, withMedia: boolean
) {
  const entry = "caseId" in selected
    ? { kind: "restore" as const, row: await hiddenCase(table, mod, selected.caseId) }
    : { kind: "report" as const, row: await currentReport(table, mod, selected) };
  const row = entry.row;
  const reviewed = await readTarget(documentClient, table, row, withMedia);
  const { post, comment } = reviewed;
  if (comment?.profileId === mod.user.profileId) throw new StaleReview();
  const details = entry.kind === "report" ? subject(entry.row) : {
    postId: entry.row.postId, target: entry.row.target,
    reason: entry.row.reason, reportedAt: entry.row.reportedAt
  };
  const profiles = requireEnv("PROFILES_TABLE_NAME");
  const previewOnly = !row.commentId && row.target !== "post";
  const visibleState = post?.status === (entry.kind === "restore" ? "HIDDEN" : "READY") &&
    (!previewOnly || Boolean(publicPreviewOf(post)));
  const creator = visibleState && (!row.commentId || comment)
    ? await getProfileById(profiles, row.profileId) : undefined;
  const author = creator && comment && comment.profileId !== row.profileId
    ? await getProfileById(profiles, comment.profileId) : creator;
  const available = Boolean(author);
  const actions: z.infer<typeof action>[] = [];
  if (entry.kind === "restore") {
    if (!available || post?.status !== "HIDDEN" || entry.row.hiddenVersion !== post.version ||
        entry.row.originalVisibility !== (post.visibility ?? null) ||
        entry.row.postCreatedAt !== post.createdAt) throw new StaleReview();
    actions.push("restore-post");
  } else {
    actions.push("resolve");
    if (available && post?.status === "READY") {
      if (comment) actions.push("remove-comment");
      if (row.target === "post") actions.push("hide-post");
      if (row.target === "preview" && publicPreviewOf(post)) actions.push("clear-preview");
    }
  }

  const canShowMedia = row.target === "post" && available;
  // A previously valid grant to inspect media or to act cannot outlive
  // a change to the target, including a switch to an unavailable author.
  const version = revision([contentVersion(reviewed), actions, author?.profileId, author?.username]);
  return { entry, reviewed, actions, details, author, available, canShowMedia, version };
}

export async function inspect(
  table: string, mod: Moderator, input: z.infer<typeof reviewRequest>
): Promise<Review> {
  const selected = "caseId" in input ? { caseId: input.caseId }
    : await readReference(mod, "report", input.reportToken, selection);
  const withMedia = input.includeMedia === true;
  const current = await loadReview(table, mod, selected, withMedia);
  const { entry, reviewed, details, version, available, canShowMedia, author, actions } = current;
  const { post, comment } = reviewed;
  if (withMedia && !canShowMedia) throw new StaleReview();
  const target = entry.row.target;
  return {
    ...details, actions, canShowMedia,
    reviewToken: await reference(mod, "decision", { source: selected, version, withMedia }),
    status: available && post ? post.status : "MISSING",
    ...(author && typeof author.username === "string" && { author: author.username }),
    ...(available && post && !entry.row.commentId && {
      visibility: visibilityOf(post), publicPreview: publicPreviewOf(post),
      // A legacy report does not prove that the reporter could see the
      // content behind a paywall.
      ...(target === "post" && { caption: post.caption }),
      ...(withMedia && { media: await signReviewMedia(post) })
    }),
    ...(available && comment && { comment: comment.body })
  };
}
