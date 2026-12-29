import type { PublishAudience } from "@digital-content/core/posts";
import { previewFor } from "./studio";
import type { Submission } from "./create-post-api";

export type DraftSummary = {
  id: string;
  profileId: string;
  savedAt: number;
  caption: string;
  publicPreview?: string;
  visibility: PublishAudience;
  count: number;
  video: boolean;
  submission?: Submission;
};

export type Draft = DraftSummary & { files: File[] };

export const draftsKey = (profileId: string) => ["studio-drafts", profileId];

function openDrafts(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("orbit-studio", 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      const summaries = db.createObjectStore("summaries", { keyPath: ["profileId", "id"] });
      summaries.createIndex("by-profile", "profileId");
      db.createObjectStore("media");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Keep the lightweight list separate from large attachments. Commit both stores
// together so a failed write (including a quota error) leaves old drafts intact.
async function access<T>(
  mode: IDBTransactionMode,
  run: (summaries: IDBObjectStore, media: IDBObjectStore) => { readonly result: T },
) {
  const db = await openDrafts();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(["summaries", "media"], mode);
      transaction.onabort = () => reject(transaction.error);
      try {
        const request = run(transaction.objectStore("summaries"), transaction.objectStore("media"));
        transaction.oncomplete = () => resolve(request.result);
      } catch (error) {
        transaction.abort();
        reject(error);
      }
    });
  } finally {
    db.close();
  }
}

export async function listDrafts(profileId: string) {
  const drafts = await access<DraftSummary[]>("readonly", summaries =>
    summaries.index("by-profile").getAll(profileId),
  );
  return drafts.sort((a, b) => b.savedAt - a.savedAt);
}

// Finalization needs the original reservation, not another copy of the files.
export function loadDraftSummary(profileId: string, id: string) {
  return access<DraftSummary | undefined>("readonly", summaries => summaries.get([profileId, id]));
}

export async function loadDraft(profileId: string, id: string): Promise<Draft> {
  const [summary, files] = await access<[DraftSummary, File[]]>("readonly", (summaries, media) => {
    const summary = summaries.get([profileId, id]);
    const attachments = media.get([profileId, id]);
    return {
      get result(): [DraftSummary, File[]] { return [summary.result, attachments.result]; },
    };
  });
  if (!summary || !files || files.length !== summary.count) {
    throw new Error("This draft is no longer available on this device.");
  }
  return { ...summary, files };
}

export async function saveDraft(
  draft: Pick<Draft, "profileId" | "caption" | "publicPreview" | "visibility" | "files"> & { id?: string },
) {
  const { profileId, caption, visibility, files } = draft;
  const summary: DraftSummary = {
    profileId,
    // Identify the exact revision. Publishing a stale draft in another tab
    // may remove that revision but must never discard a newer local save.
    id: crypto.randomUUID(),
    savedAt: Date.now(),
    caption,
    publicPreview: previewFor(visibility, draft.publicPreview),
    visibility,
    count: files.length,
    video: files[0]?.type.startsWith("video/") ?? false,
  };
  await access("readwrite", (summaries, media) => {
    if (draft.id) {
      const previous = [profileId, draft.id];
      const current = summaries.get(previous);
      current.onsuccess = () => {
        // A concurrent tab started publishing this revision. Preserve its
        // recovery data while the new copy receives a different key.
        if (current.result?.submission) return;
        summaries.delete(previous);
        media.delete(previous);
      };
    }
    media.put(files, [profileId, summary.id]);
    return summaries.put(summary);
  });
  return { ...summary, files };
}

// A saved copy bridges the gap between uploading files and receiving a
// response from POST /posts. Keep the metadata update in one transaction
// and never recreate a draft already removed by a different tab.
export async function setSubmission(
  profileId: string,
  id: string,
  change: { attach: Submission } | { clear: string },
) {
  const submission = "attach" in change ? change.attach : undefined;
  const expected = "clear" in change ? change.clear : change.attach.postId;
  const found = await access<DraftSummary | undefined>("readwrite", summaries => {
    const request = summaries.get([profileId, id]);
    request.onsuccess = () => {
      const draft = request.result;
      if (draft?.submission && draft.submission.postId !== expected) return;
      if (draft) summaries.put({ ...draft, submission });
    };
    return request;
  });
  if (submission && (!found || (found.submission && found.submission.postId !== expected))) {
    throw new Error("Draft changed in another tab. Reopen it and try again.");
  }
}

export async function removeDraft(profileId: string, id: string, publishedPostId?: string) {
  await access("readwrite", (summaries, media) => {
    const key = [profileId, id];
    const request = summaries.get(key);
    request.onsuccess = () => {
      const pending = request.result?.submission;
      if (publishedPostId && pending && pending.postId !== publishedPostId) return;
      media.delete(key);
      summaries.delete(key);
    };
    return request;
  });
}
