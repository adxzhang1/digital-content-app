import {
  createPost, createPostUpload, PostRejectedError, PublishingDelayedError,
  submissionFor, uploadFile, type Publication, type Submission,
} from "./create-post-api";
import { loadDraftSummary, setSubmission, type DraftSummary } from "./drafts";
import { uploadInBatches } from "./media";
import { storePending, type PendingPost } from "./recovery";

export async function uploadPostMedia(
  profileId: string, files: File[], signal: AbortSignal, onProgress: (percent: number) => void,
) {
  const { postId, media } = await createPostUpload({ files, profileId, signal });
  signal.throwIfAborted();
  const loaded = files.map(() => 0);
  const bytes = files.reduce((sum, file) => sum + file.size, 0);
  onProgress(0);
  await uploadInBatches(files, signal, (file, index) =>
    uploadFile(file, media[index].upload, signal, value => {
      loaded[index] = value;
      onProgress(Math.round(100 * loaded.reduce((a, b) => a + b, 0) / bytes));
    }),
  );
  signal.throwIfAborted();
  return submissionFor(postId, media);
}

type Content = Pick<DraftSummary, "profileId" | "caption" | "visibility" | "publicPreview">;

function publicationFor(submission: Submission, { profileId, caption, visibility, publicPreview }: Content) {
  return { ...submission, profileId, caption: caption.trim(), visibility, publicPreview };
}

async function submit(publication: Publication, pending: PendingPost) {
  try {
    await createPost(publication);
    return pending;
  } catch (error) {
    if (!(error instanceof PublishingDelayedError)) throw error;
    const delayed = { ...pending, retryAt: error.retryAt };
    storePending(publication.profileId, delayed);
    return delayed;
  }
}

// Keep a retry path before sending the first request. A timeout can occur
// after the server committed the post, so only a definite rejection can
// release the draft for another upload without checking status first.
export async function publishPost(
  submission: Submission,
  content: Content & { draftId?: string; recovery: boolean },
): Promise<PendingPost> {
  const { profileId, draftId, recovery } = content;
  if (draftId && recovery) await setSubmission(profileId, draftId, { attach: submission });
  const publication = publicationFor(submission, content);
  const pending = {
    postId: submission.postId, draftId, recovery,
    retry: recovery ? undefined : publication,
  };
  storePending(profileId, pending);
  try {
    return await submit(publication, pending);
  } catch (error) {
    if (!(error instanceof PostRejectedError)) return pending;
    storePending(profileId, null);
    if (draftId && recovery) await setSubmission(profileId, draftId, { clear: submission.postId });
    throw error;
  }
}

export async function resumePost(profileId: string, pending: PendingPost) {
  if (pending.retry) return submit(pending.retry, pending);
  const draft = pending.draftId ? await loadDraftSummary(profileId, pending.draftId) : undefined;
  if (draft?.submission?.postId !== pending.postId) throw new Error("No recovery copy found.");
  return submit(publicationFor(draft.submission, draft), pending);
}
