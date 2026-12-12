"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { profileQueryKey } from "@/features/profile/profile-api";
import { profilePostsQueryKey } from "@/features/profile/profile-post-api";
import {
  createPost,
  createPostUpload,
  uploadFile,
  getPostStatus,
  MissingPostError,
} from "@/features/create-post/create-post-api";
import {
  acceptedTypes,
  mediaError,
  moveMedia,
} from "@/features/create-post/media";
import { Modal } from "../modal";
import styles from "./create-post.module.css";

type Props = {
  profileId: string;
  username: string;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
};

type Preview = { file: File; url: string };
type Phase = "editing" | "preparing" | "uploading" | "publishing";

function readPending(key: string) {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

export function CreatePostForm({
  profileId,
  username,
  open,
  onOpen,
  onClose,
}: Props) {
  const client = useQueryClient();
  const storageKey = "pending-post:" + profileId;
  const [postId, setPostId] = useState(() => readPending(storageKey));
  const [items, setItems] = useState<Preview[]>([]);
  const urls = useRef(new Set<string>());
  const [caption, setCaption] = useState("");
  const [phase, setPhase] = useState<Phase>("editing");
  const [error, setError] = useState("");
  const [progress, setProgress] = useState(0);
  const upload = useRef<AbortController | null>(null);
  const dragIndex = useRef<number | null>(null);
  const busy = phase !== "editing";
  const video = items[0]?.file.type.startsWith("video/");
  const status = useQuery({
    queryKey: ["processing", profileId, postId],
    enabled: !!postId && !busy,
    queryFn: ({ signal }) => getPostStatus(postId!, signal),
    staleTime: 0,
    retry: 2,
    refetchInterval: (query) =>
      query.state.data?.status === "PROCESSING" && !query.state.error
        ? Math.min(15000, 2000 + query.state.dataUpdateCount * 500)
        : false,
  });
  const ready = status.data?.status === "READY";
  const failed =
    status.data?.status === "FAILED" ||
    status.data?.status === "DELETED" ||
    status.error instanceof MissingPostError;
  const dirty = !!(items.length || caption);

  useEffect(() => {
    const live = urls.current;
    return () => {
      upload.current?.abort();
      live.forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  useEffect(() => {
    if (!dirty || postId) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, postId]);

  useEffect(() => {
    if (!ready) return;
    void client.invalidateQueries({ queryKey: profileQueryKey(username) });
    void client.invalidateQueries({ queryKey: profilePostsQueryKey(username) });
    try {
      sessionStorage.removeItem(storageKey);
    } catch {}
  }, [ready, client, username, storageKey]);

  function remember(id: string | null) {
    setPostId(id);
    try {
      if (id) sessionStorage.setItem(storageKey, id);
      else sessionStorage.removeItem(storageKey);
    } catch {
      /* Private browsing may disable storage. */
    }
  }

  function clearDraft() {
    urls.current.forEach((url) => URL.revokeObjectURL(url));
    urls.current.clear();
    setItems([]);
    setCaption("");
    setError("");
    setProgress(0);
  }

  function close() {
    if (busy) {
      setError(
        phase === "publishing"
          ? "Please wait while we save your post."
          : "Cancel the upload before closing.",
      );
      return;
    }
    if (postId && !ready) {
      onClose();
      return;
    }
    if (!ready && dirty && !window.confirm("Discard this post and its media?"))
      return;
    clearDraft();
    remember(null);
    onClose();
  }

  function add(files: File[]) {
    if (!files.length || busy) return;
    const message = mediaError([...items.map((item) => item.file), ...files]);
    setError(message);
    if (message) return;
    setItems([
      ...items,
      ...files.map((file) => {
        const url = URL.createObjectURL(file);
        urls.current.add(url);
        return { file, url };
      }),
    ]);
  }

  function remove(item: Preview) {
    URL.revokeObjectURL(item.url);
    urls.current.delete(item.url);
    setItems(items.filter((current) => current !== item));
    setError("");
  }

  async function publish(event: FormEvent) {
    event.preventDefault();
    if (upload.current || postId) return;
    const files = items.map((item) => item.file);
    const invalid = mediaError(files);
    if (invalid) return setError(invalid);
    const controller = new AbortController();
    upload.current = controller;
    const { signal } = controller;
    setError("");
    setProgress(0);
    setPhase("preparing");
    let submitted = false;
    try {
      const prepared = await createPostUpload({ files, profileId, signal });
      signal.throwIfAborted();
      setPhase("uploading");
      const loaded = files.map(() => 0);
      const bytes = files.reduce((sum, file) => sum + file.size, 0);
      await Promise.all(
        files.map((file, index) =>
          uploadFile(file, prepared.media[index].upload, signal, (value) => {
            loaded[index] = value;
            setProgress(
              Math.round((100 * loaded.reduce((a, b) => a + b, 0)) / bytes),
            );
          }),
        ),
      );
      signal.throwIfAborted();
      setPhase("publishing");
      // After submission, resolve an uncertain response by checking this ID before allowing a retry.
      submitted = true;
      remember(prepared.postId);
      await createPost({ ...prepared, profileId, caption: caption.trim() });
    } catch (err) {
      if (!submitted) {
        setError(
          signal.aborted
            ? "Upload canceled. Your draft is still here."
            : err instanceof Error && !(err instanceof TypeError)
              ? err.message
              : "Upload failed. Check your connection and retry.",
        );
        controller.abort();
      }
    } finally {
      upload.current = null;
      setPhase("editing");
    }
  }

  const message = ready
    ? "Your post is live."
    : failed
      ? "This post couldn’t be published."
      : status.isError
        ? "We couldn’t check your post yet."
        : "Processing your post…";
  if (!open)
    return postId ? (
      <button className={styles.notice} onClick={onOpen}>
        {message} {ready ? "Done" : "View status"} →
      </button>
    ) : null;
  return (
    <Modal title="Create post" onClose={close}>
      <div className={styles.composer}>
        {postId && !busy ? (
          <div className={styles.result}>
            <strong role="status">{message}</strong>
            {ready ? (
              <button className={styles.primary} onClick={close}>
                Back to profile
              </button>
            ) : failed ? (
              <button
                className={styles.primary}
                onClick={() => {
                  remember(null);
                  setError("");
                }}
              >
                Return to editor
              </button>
            ) : (
              <>
                <p>
                  You can close this window while we check. No need to upload
                  again.
                </p>
                {status.isError && (
                  <button
                    disabled={status.isFetching}
                    onClick={() => void status.refetch()}
                  >
                    Check again
                  </button>
                )}
                <button
                  onClick={() => {
                    if (
                      window.confirm(
                        "Stop tracking this post? It may still publish. Your local draft will be cleared.",
                      )
                    ) {
                      remember(null);
                      clearDraft();
                    }
                  }}
                >
                  Stop tracking
                </button>
                <button className={styles.primary} onClick={close}>
                  Close
                </button>
              </>
            )}
          </div>
        ) : (
          <form onSubmit={publish}>
            <fieldset
              disabled={busy}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                add(Array.from(e.dataTransfer.files));
              }}
            >
              {!video && items.length < 10 && (
                <label className={styles.picker}>
                  <input
                    type="file"
                    multiple
                    accept={acceptedTypes.join(",")}
                    aria-label="Attach media"
                    onChange={(event) => {
                      add(Array.from(event.target.files ?? []));
                      event.target.value = "";
                    }}
                  />
                  <strong>
                    ＋{" "}
                    {items.length ? "Add photos" : "Choose photos or a video"}
                  </strong>
                  <span>
                    {items.length
                      ? items.length + " of 10 photos"
                      : "Drop up to 10 photos or one video (50 MB max)"}
                  </span>
                  <span>JPEG, PNG, WebP · MP4, MOV, WebM</span>
                </label>
              )}
              {items.length > 0 && (
                <>
                  <div className={video ? styles.video : styles.gallery}>
                    {items.map((item, index) => (
                      <div
                        key={item.url}
                        className={styles.tile}
                        draggable={!busy}
                        onDragStart={() => {
                          dragIndex.current = index;
                        }}
                        onDragEnd={() => {
                          dragIndex.current = null;
                        }}
                        onDrop={(event) => {
                          if (dragIndex.current === null || busy) return;
                          event.preventDefault();
                          setItems(moveMedia(items, dragIndex.current, index));
                          dragIndex.current = null;
                        }}
                      >
                        {video ? (
                          <video
                            src={item.url}
                            controls
                            playsInline
                            preload="metadata"
                          />
                        ) : (
                          <img
                            src={item.url}
                            draggable={false}
                            alt={item.file.name}
                          />
                        )}
                        <button
                          className={styles.remove}
                          type="button"
                          aria-label={"Remove item " + (index + 1)}
                          onClick={() => remove(item)}
                        >
                          ×
                        </button>
                        {items.length > 1 && (
                          <div className={styles.order}>
                            <button
                              type="button"
                              aria-label={
                                "Move item " + (index + 1) + " earlier"
                              }
                              disabled={!index}
                              onClick={() =>
                                setItems(moveMedia(items, index, index - 1))
                              }
                            >
                              ←
                            </button>
                            {index === 0 ? "Cover" : index + 1}
                            <button
                              type="button"
                              aria-label={"Move item " + (index + 1) + " later"}
                              disabled={index === items.length - 1}
                              onClick={() =>
                                setItems(moveMedia(items, index, index + 1))
                              }
                            >
                              →
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </>
              )}
              <label>
                Caption <small>{caption.length} / 2,200</small>
                <textarea
                  rows={4}
                  placeholder="Write a caption…"
                  maxLength={2200}
                  value={caption}
                  onChange={(event) => setCaption(event.target.value)}
                />
              </label>
            </fieldset>
            <p>
              Posting as <strong>@{username}</strong> · Visible to signed-in
              members
            </p>
            {error && <p role="alert">{error}</p>}
            {busy && (
              <div role="status">
                {phase === "preparing"
                  ? "Preparing upload…"
                  : phase === "uploading"
                    ? "Uploading " + progress + "%"
                    : "Saving post…"}
                <progress
                  max={100}
                  value={phase === "uploading" ? progress : undefined}
                  aria-label="Upload progress"
                />
              </div>
            )}
            <footer>
              {busy && phase !== "publishing" && (
                <button type="button" onClick={() => upload.current?.abort()}>
                  Cancel upload
                </button>
              )}
              <button
                className={styles.primary}
                disabled={busy || !items.length}
                type="submit"
              >
                {busy ? "Publishing…" : "Publish"}
              </button>
            </footer>
          </form>
        )}
      </div>
    </Modal>
  );
}
