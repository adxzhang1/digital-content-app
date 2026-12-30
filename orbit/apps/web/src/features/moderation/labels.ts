import type { Action, Rationale, Reason, Target } from "@digital-content/core/moderation";

export const targetNames: Record<Target, string> = {
  post: "Post",
  comment: "Comment",
  preview: "Public preview",
};

export const reasonNames: Record<Reason, string> = {
  spam: "Spam or scam",
  harassment: "Harassment or hate",
  unsafe: "Unsafe content",
  rights: "Rights violation",
  other: "Other",
};

export const rationales: Record<Rationale, string> = {
  ...reasonNames,
  "no-violation": "No violation found",
  duplicate: "Duplicate report",
  unavailable: "Content unavailable",
  appeal: "Appeal accepted",
  mistake: "Hidden by mistake",
};

export const actions: Record<Action, { name: string; past: string; confirm: string; description: string }> = {
  resolve: {
    name: "Dismiss report", past: "Report dismissed", confirm: "Confirm dismissal",
    description: "Close this report and leave the content as it is. Other reports will stay open.",
  },
  "hide-post": {
    name: "Hide post", past: "Post hidden", confirm: "Confirm hiding this post",
    description: "Remove the post from feeds, profiles and shared links for all viewers. A moderator can review it for restoration in Decisions.",
  },
  "remove-comment": {
    name: "Remove comment", past: "Comment removed", confirm: "Confirm removal",
    description: "Permanently delete this comment and its activity notification. This cannot be undone.",
  },
  "clear-preview": {
    name: "Clear preview", past: "Preview cleared", confirm: "Confirm preview removal",
    description: "Permanently remove the public preview text. The post and its audience stay the same. This cannot be undone.",
  },
  "restore-post": {
    name: "Restore post", past: "Post restored", confirm: "Confirm restoration",
    description: "Make the post available again with its original audience and publication date.",
  },
};

const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
});
export const formatDate = (value: string) => dateFormat.format(new Date(value));
