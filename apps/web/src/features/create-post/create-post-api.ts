import { getCurrentIdToken } from "@/lib/auth-client";
import { publicConfig } from "@/lib/config";
import { previewFor, type PublishAudience } from "./studio";
import type { Insights } from "./insights";

export type PostProcessingStatus =
  "UPLOADING" | "PROCESSING" | "READY" | "FAILED" | "DELETED" | "HIDDEN";

export type UploadMedia = {
  mediaId: string;
  position: number;
  type: "IMAGE" | "VIDEO";
  contentType:
    | "image/jpeg"
    | "image/png"
    | "image/webp"
    | "video/mp4"
    | "video/quicktime"
    | "video/webm";
  originalKey: string;
  upload: {
    url: string;
    fields: Record<string, string>;
  };
};

export type Submission = {
  postId: string;
  media: Omit<UploadMedia, "upload">[];
};

export type Publication = Submission & {
  caption: string;
  publicPreview?: string;
  visibility: PublishAudience;
  profileId: string;
};

// Only persist the reservation metadata, never S3 credentials or signed fields.
export function submissionFor(postId: string, media: UploadMedia[]): Submission {
  return {
    postId,
    media: media.map(({ mediaId, position, type, originalKey, contentType }) =>
      ({ mediaId, position, type, originalKey, contentType })),
  };
}

export type PostStatus = {
  postId: string;
  profileId: string;
  status: PostProcessingStatus;
  createdAt: string;
  updatedAt: string;
};

const apiBaseUrl = publicConfig.apiBaseUrl;

export async function createPostUpload({
  files,
  signal,
  profileId,
}: {
  files: File[];
  signal: AbortSignal;
  profileId: string;
}) {
  const idToken = await getCurrentIdToken();
  const response = await fetch(`${apiBaseUrl}/posts/upload`, {
    signal,
    method: "POST",
    headers: {
      authorization: `Bearer ${idToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      profileId,
      media: files.map((file) => ({
        contentType: file.type,
        sizeBytes: file.size,
      })),
    }),
  });
  const data = (await response.json()) as {
    postId?: string;
    media?: UploadMedia[];
    message?: string;
  };

  if (!response.ok || !data.postId || data.media?.length !== files.length) {
    throw new Error(data.message ?? "Could not prepare uploads.");
  }

  return {
    media: data.media,
    postId: data.postId,
  };
}

export function uploadFile(
  file: File,
  upload: UploadMedia["upload"],
  signal: AbortSignal,
  onProgress: (loaded: number) => void,
) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    signal.addEventListener("abort", abort, { once: true });
    request.addEventListener("loadend", () =>
      signal.removeEventListener("abort", abort),
    );
    request.addEventListener("abort", () => reject(signal.reason));
    request.timeout = 300_000;
    request.addEventListener("timeout", () =>
      reject(new Error("Upload timed out. Check your connection and retry.")),
    );
    const formData = new FormData();

    Object.entries(upload.fields).forEach(([name, value]) => {
      formData.append(name, value);
    });
    formData.append("file", file);

    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) {
        onProgress(Math.round((event.loaded / event.total) * file.size));
      }
    });
    request.addEventListener("load", () => {
      if (request.status >= 200 && request.status < 300) {
        onProgress(file.size);
        resolve();
        return;
      }

      reject(new Error("Media upload failed."));
    });
    request.addEventListener("error", () =>
      reject(new Error("Media upload failed.")),
    );
    request.open("POST", upload.url);
    request.send(formData);
  });
}

export async function createPost({
  caption,
  publicPreview,
  visibility,
  media,
  postId,
  profileId,
}: Publication) {
  const idToken = await getCurrentIdToken();
  const response = await fetch(`${apiBaseUrl}/posts`, {
    method: "POST",
    signal: AbortSignal.timeout(30_000),
    headers: {
      authorization: `Bearer ${idToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      postId,
      profileId,
      caption,
      publicPreview: previewFor(visibility, publicPreview),
      visibility,
      media,
    }),
  });
  const data = (await response.json()) as {
    post?: unknown;
    code?: string;
    message?: string;
  };

  if (!response.ok || !data.post) {
    if ((response.status === 503 && data.code === "QUEUE_UNAVAILABLE") ||
      (response.status === 429 && data.code === "QUEUE_RETRY_LATER")) {
      throw new PublishingDelayedError();
    }
    // A 409 can mean a second tab already finalized this reservation.
    // Check its status before offering a fresh upload, just as for a timeout.
    if (response.status >= 400 && response.status < 500 && ![408, 409].includes(response.status)) {
      throw new PostRejectedError(data.message ?? "Could not create post.");
    }
    throw new Error(data.message ?? "Could not create post.");
  }
}

export async function getPostStatus(
  postId: string,
  signal: AbortSignal,
): Promise<PostStatus> {
  const idToken = await getCurrentIdToken();
  const response = await fetch(
    `${apiBaseUrl}/posts/${encodeURIComponent(postId)}`,
    {
      signal,
      cache: "no-store",
      headers: { authorization: `Bearer ${idToken}` },
    },
  );
  if (response.status === 404) throw new MissingPostError();
  const data = (await response.json()) as { post?: PostStatus };
  if (!response.ok || data.post?.postId !== postId)
    throw new Error("Could not check post status.");
  return data.post;
}

export class MissingPostError extends Error {}
export class PostRejectedError extends Error {}
export class PublishingDelayedError extends Error {
  readonly retryAt = Date.now() + 10_000;
}

export async function updatePostText(
  username: string, postId: string, changes: { caption?: string; publicPreview?: string },
) {
  const token = await getCurrentIdToken();
  const response = await fetch(
    `${apiBaseUrl}/profiles/${encodeURIComponent(username)}/posts/${encodeURIComponent(postId)}`,
    {
      method: "PATCH",
      signal: AbortSignal.timeout(15_000),
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(changes),
    },
  );
  const data = await response.json() as {
    message?: string;
    post?: { postId: string; caption: string; publicPreview?: string };
  };
  if (!response.ok || data.post?.postId !== postId || typeof data.post.caption !== "string") {
    throw new Error(data.message ?? "Could not update this post.");
  }
  return data.post;
}

export const insightsKey = (profileId: string) => ["studio-insights", profileId];

export async function getInsights(signal: AbortSignal) {
  const token = await getCurrentIdToken();
  const response = await fetch(`${apiBaseUrl}/me/insights`, {
    cache: "no-store",
    signal,
    headers: { authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error("Couldn’t load your insights.");
  const data = await response.json() as Insights;
  if (!Array.isArray(data.posts) || !Number.isFinite(Date.parse(data.asOf))) {
    throw new Error("Unexpected insights response.");
  }
  return data;
}
