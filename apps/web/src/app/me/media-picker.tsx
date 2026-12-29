import { ArrowLeft, ArrowRight, UploadCloud, X } from "lucide-react";
import { useCallback, useRef } from "react";
import { maxPhotosPerPost, maxVideoSeconds } from "@digital-content/core/media";
import { acceptedTypes, mediaError, moveMedia, photoLimit, videoLimit } from "@/features/create-post/media";
import styles from "./create-post.module.css";

type Props = {
  files: File[];
  onFiles: (files: File[]) => void;
  onError: (message: string) => void;
  onVideoTooLong: (tooLong: boolean) => void;
  disabled: boolean;
};

function Preview({ file, onVideoTooLong }: Pick<Props, "onVideoTooLong"> & { file: File }) {
  const attach = useCallback((node: HTMLImageElement | HTMLVideoElement | null) => {
    if (!node) return;
    const url = URL.createObjectURL(file);
    node.src = url;
    return () => {
      if (node instanceof HTMLVideoElement) node.pause();
      URL.revokeObjectURL(url);
    };
  }, [file]);

  if (file.type.startsWith("video/")) {
    return (
      <video
        ref={attach}
        aria-label={"Video preview of " + file.name}
        controls
        playsInline
        preload="metadata"
        onLoadedMetadata={event => {
          const duration = event.currentTarget.duration;
          onVideoTooLong(Number.isFinite(duration) && duration > maxVideoSeconds);
        }}
      />
    );
  }
  // eslint-disable-next-line @next/next/no-img-element -- Local blob URLs only exist while the preview is mounted.
  return <img ref={attach} draggable={false} alt={file.name} />;
}

export function ReviewMedia({ files, onVideoTooLong }: Pick<Props, "files" | "onVideoTooLong">) {
  if (files[0]?.type.startsWith("video/")) {
    return <Preview file={files[0]} onVideoTooLong={onVideoTooLong} />;
  }
  return (
    <ol className={styles.reviewPhotos} role="list" aria-label="Photo order">
      {files.map((file, index) => (
        <li key={index}>
          <Preview file={file} onVideoTooLong={onVideoTooLong} />
          <span>{index === 0 ? "Cover" : index + 1}</span>
        </li>
      ))}
    </ol>
  );
}

export function MediaPicker({ files, onFiles, onError, onVideoTooLong, disabled }: Props) {
  const dragging = useRef<number | null>(null);
  const video = files[0]?.type.startsWith("video/");

  function add(incoming: File[]) {
    if (disabled || !incoming.length) return;
    const next = [...files, ...incoming];
    const error = mediaError(next);
    onError(error);
    if (!error) onFiles(next);
  }

  return (
    <div
      className={styles.media}
      onDragOver={event => event.preventDefault()}
      onDrop={event => {
        event.preventDefault();
        add(Array.from(event.dataTransfer.files));
      }}
    >
      {!video && files.length < maxPhotosPerPost && (
        <label className={styles.picker}>
          <input
            type="file"
            multiple
            accept={acceptedTypes.join(",")}
            aria-label="Attach media"
            aria-describedby={files.length ? "media-limits" : "media-limits media-formats media-location"}
            onChange={event => {
              add(Array.from(event.target.files ?? []));
              event.target.value = "";
            }}
          />
          <strong><UploadCloud size={20} aria-hidden />{files.length ? "Add photos" : "Choose photos or a video"}</strong>
          <span id="media-limits">
            {files.length
              ? `${files.length} of ${maxPhotosPerPost} photos`
              : `Up to ${maxPhotosPerPost} photos (${photoLimit} each) or one ${maxVideoSeconds / 60} min video (${videoLimit})`}
          </span>
          {!files.length && <>
            <span id="media-formats">JPEG, PNG, WebP · MP4, MOV, WebM</span>
            <span id="media-location">Original files can include location data. Turn off Location in sharing options to omit it.</span>
          </>}
        </label>
      )}
      {files.length > 0 && (
        <div className={styles.gallery}>
          {files.map((file, index) => (
            <div key={index} className={styles.tile} draggable={!disabled && files.length > 1}
              onDragStart={() => { dragging.current = index; }}
              onDragEnd={() => { dragging.current = null; }}
              onDrop={event => {
                if (dragging.current === null || disabled) return;
                event.preventDefault();
                onFiles(moveMedia(files, dragging.current, index));
                dragging.current = null;
              }}
            >
              <Preview file={file} onVideoTooLong={onVideoTooLong} />
              <button type="button" className={styles.remove} aria-label={"Remove item " + (index + 1)}
                onClick={() => {
                  onFiles(files.filter((_, i) => i !== index));
                  onError("");
                }}>
                <X size={18} />
              </button>
              {files.length > 1 && (
                <div className={styles.order}>
                  <button type="button" disabled={!index} aria-label={"Move item " + (index + 1) + " earlier"}
                    onClick={() => onFiles(moveMedia(files, index, index - 1))}><ArrowLeft size={16} /></button>
                  {index === 0 ? "Cover" : index + 1}
                  <button type="button" disabled={index === files.length - 1}
                    aria-label={"Move item " + (index + 1) + " later"}
                    onClick={() => onFiles(moveMedia(files, index, index + 1))}><ArrowRight size={16} /></button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
