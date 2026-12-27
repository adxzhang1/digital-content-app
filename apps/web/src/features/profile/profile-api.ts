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
  status: string;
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
export type PictureSession = { uid: string; signal: AbortSignal };

export async function createProfilePictureUpload(file: File, { uid, signal }: PictureSession) {
  if (!isProfilePictureContentType(file.type)) {
    throw new Error(
      `Profile picture must be JPEG, PNG, or WebP. Selected file type: ${getSelectedFileType(file)}.`
    );
  }

  const idToken = await getCurrentIdToken(false, uid);
  const response = await fetch(`${apiBaseUrl}/me/profile-picture`, {
    signal,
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

  if (!response.ok || !data.profilePicture?.imageId || !data.upload) {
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

export async function completeProfilePictureUpload(imageId: string, { uid, signal }: PictureSession) {
  signal.throwIfAborted();
  const idToken = await getCurrentIdToken(false, uid);
  const response = await fetch(`${apiBaseUrl}/me/profile-picture/complete`, {
    signal,
    method: "POST",
    headers: {
      authorization: `Bearer ${idToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      imageId,
    }),
  });
  const data = (await response.json()) as {
    profilePicture?: ProfilePictureStatus;
    message?: string;
  };

  if (!response.ok || !data.profilePicture) {
    throw new Error(data.message ?? "Could not complete profile picture upload.");
  }

  return data.profilePicture;
}

async function getProfilePictureStatus(imageId: string, { uid, signal }: PictureSession) {
  signal.throwIfAborted();
  const idToken = await getCurrentIdToken(false, uid);
  const response = await fetch(`${apiBaseUrl}/me/profile-picture/${imageId}`, {
    signal,
    headers: {
      authorization: `Bearer ${idToken}`,
    },
  });
  const data = (await response.json()) as {
    profilePicture?: ProfilePictureStatus;
    message?: string;
  };

  if (!response.ok || !data.profilePicture) {
    throw new Error(data.message ?? "Could not load profile picture status.");
  }

  return data.profilePicture;
}

export async function waitForProfilePicture({
  imageId,
  username,
}: {
  imageId: string;
  username: string;
}, session: PictureSession) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const profilePicture = await getProfilePictureStatus(imageId, session);

    if (profilePicture.status === "READY") {
      // The public profile lookup can lag behind the worker's status update.
      const profile = await getProfile(username, { cache: "no-store", signal: session.signal });
      if (profile?.image?.imageId === imageId) {
        assertCurrentAccount(session.uid);
        return profile;
      }
    }

    if (profilePicture.status === "FAILED") {
      throw new Error("Profile picture processing failed.");
    }

    await new Promise((resolve) => window.setTimeout(resolve, 1500));
  }

  throw new Error("Profile picture is still processing. Check back shortly.");
}
