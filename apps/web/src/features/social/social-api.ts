import { getCurrentIdToken } from "@/lib/auth-client";
import { publicConfig } from "@/lib/config";
import type { PostVisibility } from "@/features/profile/profile-data";

export type Comment = {
  commentId: string;
  body: string;
  displayName: string;
  username?: string;
  createdAt: string;
  canDelete: boolean;
};

export type SavedPost = {
  postId: string;
  username?: string;
  visibility?: PostVisibility;
  thumbnail?: string;
  caption?: string;
};

export type CommentPage = { comments: Comment[]; nextCursor?: string; commentCount: number };
export type SavedPage = { saved: SavedPost[]; nextCursor?: string };

export const savedKey = (userId?: string) => ["social", userId, "saved"];
export const isSavedKey = (userId: string | undefined, postId: string) =>
  ["social", userId, "is-saved", postId];
export const commentsKey = (userId: string | undefined, postId: string) =>
  ["social", userId, "comments", postId];

const page = (cursor?: string) => cursor ? "?" + new URLSearchParams({ cursor }) : "";
const postPath = (id: string) => "/posts/" + encodeURIComponent(id);

export class SocialRequestError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, method = "GET", payload?: object, signal?: AbortSignal) {
  const token = await getCurrentIdToken();
  const response = await fetch(publicConfig.apiBaseUrl + path, {
    signal,
    method,
    cache: "no-store",
    headers: {
      authorization: "Bearer " + token,
      ...(payload && { "content-type": "application/json" }),
    },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new SocialRequestError(error.message || "Something went wrong. Try again.", response.status);
  }
  return response.json() as Promise<T>;
}

export const socialApi = {
  saved: (cursor?: string, signal?: AbortSignal) =>
    request<SavedPage>("/me/saved" + page(cursor), "GET", undefined, signal),
  isSaved: async (id: string, signal?: AbortSignal) =>
    (await request<{ saved: boolean }>(postPath(id) + "/saved", "GET", undefined, signal)).saved,
  save: (id: string, saved: boolean, signal?: AbortSignal) =>
    request<{ saved: boolean }>(postPath(id) + "/saved", saved ? "PUT" : "DELETE", undefined, signal),
  comments: (id: string, cursor?: string, signal?: AbortSignal) =>
    request<CommentPage>(postPath(id) + "/comments" + page(cursor), "GET", undefined, signal),
  comment: (id: string, body: string, requestId: string) =>
    request(postPath(id) + "/comments", "POST", { body, requestId }),
  deleteComment: (id: string, commentId: string) =>
    request(postPath(id) + "/comments/" + encodeURIComponent(commentId), "DELETE"),
  reportPost: (id: string, reason: string, target: "post" | "preview") =>
    request(postPath(id) + "/reports", "POST", { reason, target }),
  reportComment: (id: string, reason: string, commentId: string) =>
    request(postPath(id) + "/comments/" + encodeURIComponent(commentId) + "/reports", "POST", { reason }),
};
