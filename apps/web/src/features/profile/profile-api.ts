import { publicConfig } from "@/lib/config";
import { assertCurrentAccount, getCurrentIdToken } from "@/lib/auth-client";
import type { Profile } from "./profile-data";

export type { Profile } from "./profile-data";

const apiBaseUrl = publicConfig.apiBaseUrl;

const allowedProfilePictureTypes = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export const profileQueryKey = (username: string) => ["profile", username];

type ProfilePictureContentType = (typeof allowedProfilePictureTypes)[number];

type ProfilePictureStatus = {
  imageId: string;
  profileId: string;
  status: "UPLOADING" | "PROCESSING" | "READY" | "FAILED";
  width?: number;
  height?: number;
  createdAt?: string;
  updatedAt?: string;
};

type PresignedPostUpload = {
  url: string;
  fields: Record<string, string>;
};

function isProfilePictureContentType(
  contentType: string
): contentType is ProfilePictureContentType {
  return allowedProfilePictureTypes.includes(
    contentType as ProfilePictureContentType
  );
}

function getSelectedFileType(file: File) {
  return file.type || "unknown";
}

export async function getProfile(
  username: string,
  init?: RequestInit
): Promise<Profile | null> {
  const response = await fetch(`${apiBaseUrl}/profiles/${encodeURIComponent(username)}`, init);

  if (response.status === 404) {
    return null;
  }

  if (!response.ok) {
    throw new Error("Could not load profile.");
  }

  const data = (await response.json()) as {
    profile?: Profile;
    message?: string;
  };

  if (!data.profile) {
    throw new Error(data.message ?? "Could not load profile.");
  }

  return data.profile;
}

export async function updateCurrentProfile({
  bio,
  displayName,
}: {
  bio: string;
  displayName: string;
}) {
  const idToken = await getCurrentIdToken();
  const response = await fetch(`${apiBaseUrl}/me/profile`, {
    method: "PATCH",
    headers: {
      authorization: `Bearer ${idToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      bio,
      displayName,
    }),
  });
  const data = (await response.json()) as {
    profile?: Profile;
    message?: string;
  };

  if (!response.ok || !data.profile) {
    throw new Error(data.message ?? "Could not update profile.");
  }

  return data.profile;
}

// Every step belongs to the session that chose the file. A tab can switch
// accounts while an earlier upload is waiting on storage or processing.
export type PictureSession = { uid: string; profileId: string; signal: AbortSignal };

function checkSession({ uid, signal }: PictureSession) {
  signal.throwIfAborted();
  assertCurrentAccount(uid);
}

export async function createProfilePictureUpload(file: File, session: PictureSession) {
  if (!isProfilePictureContentType(file.type)) {
    throw new Error(
      `Profile picture must be JPEG, PNG, or WebP. Selected file type: ${getSelectedFileType(file)}.`
    );
  }

  checkSession(session);
  const idToken = await getCurrentIdToken(false, session.uid);
  const response = await fetch(`${apiBaseUrl}/me/profile-picture`, {
    signal: AbortSignal.any([session.signal, AbortSignal.timeout(15_000)]),
    method: "POST",
    headers: {
      authorization: `Bearer ${idToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      contentType: file.type,
      sizeBytes: file.size,
    }),
  });
  const data = (await response.json()) as {
    profilePicture?: ProfilePictureStatus;
    upload?: PresignedPostUpload;
    message?: string;
  };

  checkSession(session);
  if (!response.ok || !data.profilePicture?.imageId || !data.upload ||
      (data.profilePicture.profileId && data.profilePicture.profileId !== session.profileId)) {
    throw new Error(data.message ?? "Could not prepare profile picture upload.");
  }

  return {
    imageId: data.profilePicture.imageId,
    upload: data.upload,
  };
}

export function uploadProfilePictureFile(
  file: File,
  upload: PresignedPostUpload,
  { uid, signal }: PictureSession,
  onProgress: (progress: number) => void
) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    assertCurrentAccount(uid);
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    signal.addEventListener("abort", abort, { once: true });
    request.addEventListener("loadend", () => signal.removeEventListener("abort", abort));
    const formData = new FormData();

    Object.entries(upload.fields).forEach(([name, value]) => {
      formData.append(name, value);
    });
    formData.append("file", file);

    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    });
    request.addEventListener("load", () => {
      if (request.status >= 200 && request.status < 300) {
        onProgress(100);
        resolve();
        return;
      }

      reject(new Error("Profile picture upload failed."));
    });
    request.addEventListener("error", () =>
      reject(new Error("Profile picture upload failed."))
    );
    request.addEventListener("timeout", () =>
      reject(new Error("Profile picture upload timed out. Please try again."))
    );
    request.addEventListener("abort", () =>
      reject(new Error("Profile picture upload was canceled."))
    );
    request.open("POST", upload.url);
    request.timeout = 120_000;
    request.send(formData);
  });
}

export type PictureAttempt = {
  imageId: string;
  // null means no photo, undefined means the original profile was unavailable.
  previousId: string | null | undefined;
};

type PictureResult =
  | { kind: "saved" | "changed"; profile: Profile }
  | { kind: "retry" | "pending" | "failed"; message: string };

async function submitPicture(imageId: string, session: PictureSession) {
  checkSession(session);
  const token = await getCurrentIdToken(false, session.uid);
  try {
    const response = await fetch(`${apiBaseUrl}/me/profile-picture/complete`, {
      signal: AbortSignal.any([session.signal, AbortSignal.timeout(10_000)]),
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ imageId }),
    });
    return response.status;
  } catch {
    // The worker may already have the job. Reconcile it before offering a retry.
    checkSession(session);
    return 0;
  }
}

async function pictureStatus(imageId: string, session: PictureSession) {
  checkSession(session);
  const token = await getCurrentIdToken(false, session.uid);
  const response = await fetch(`${apiBaseUrl}/me/profile-picture/${encodeURIComponent(imageId)}`, {
    signal: AbortSignal.any([session.signal, AbortSignal.timeout(8_000)]),
    cache: "no-store",
    headers: { authorization: "Bearer " + token },
  });
  checkSession(session);
  if (response.status === 404) return "MISSING";
  const data = await response.json() as { profilePicture?: ProfilePictureStatus };
  const picture = data.profilePicture;
  if (!response.ok || picture?.imageId !== imageId || picture.profileId !== session.profileId ||
      !["UPLOADING", "PROCESSING", "READY", "FAILED"].includes(picture.status)) {
    throw new Error("Couldn’t verify the upload.");
  }
  return picture.status;
}

function pause(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    function cancel() {
      window.clearTimeout(timer);
      reject(signal.reason);
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

export async function finishProfilePicture(
  { imageId, previousId }: PictureAttempt,
  username: string,
  session: PictureSession,
  action: "submit" | "retry" | "check",
): Promise<PictureResult> {
  const bounded = { ...session, signal: AbortSignal.any([session.signal, AbortSignal.timeout(35_000)]) };
  // A retry is explicit and uses the same reservation. A status check never
  // enqueues work, even if the first response was lost or a second tab took over.
  let status = action === "submit" ? undefined : await pictureStatus(imageId, bounded);
  let submission = 0;
  if (action === "submit" || (action === "retry" && status === "UPLOADING")) {
    submission = await submitPicture(imageId, bounded);
    status = await pictureStatus(imageId, bounded);
  }

  // An accepted message can be waiting for the worker to claim the upload.
  for (const delay of [1000, 1500, 2000, 3000, 4000, 5000, 5000]) {
    if (status !== "PROCESSING" && !(status === "UPLOADING" && submission === 202)) break;
    await pause(delay, bounded.signal);
    status = await pictureStatus(imageId, bounded);
  }
  checkSession(bounded);
  if (status === "UPLOADING") {
    return {
      kind: "retry",
      message: submission === 429 || submission === 503
        ? "Your photo uploaded. Wait 10 seconds, then retry without uploading it again."
        : "Your photo uploaded. Retry processing without uploading it again.",
    };
  }
  if (status === "PROCESSING") {
    return { kind: "pending", message: "Your photo is still processing. Check again shortly." };
  }

  // A later avatar can supersede this one and delete its status row. A failed
  // job or a 404 alone is not evidence that the person's picture changed.
  const profile = await getProfile(username, { cache: "no-store", signal: bounded.signal });
  checkSession(bounded);
  if (profile?.profileId !== session.profileId || profile.username !== username) {
    throw new Error("Couldn’t verify this profile.");
  }
  const current = profile.image?.imageId;
  if (current === imageId) return { kind: "saved", profile };
  if (current && previousId !== undefined && current !== previousId) return { kind: "changed", profile };
  if (status === "READY") {
    return { kind: "pending", message: "Your photo finished processing. Check again to confirm the change." };
  }
  return {
    kind: "failed",
    message: status === "FAILED" ? "This photo couldn’t be processed. Try again or choose another photo." :
      "This upload is no longer available. Try uploading your photo again.",
  };
}
