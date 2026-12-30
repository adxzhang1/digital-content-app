export type PresignedUpload = {
  url: string;
  fields: Record<string, string>;
};

type UploadOptions = {
  signal: AbortSignal;
  timeoutMs: number;
  onProgress: (fraction: number) => void;
  failureMessage: string;
  timeoutMessage: string;
  cancelMessage?: string;
};

// Use XHR for upload progress. The signed form is the only authorization S3 needs.
export async function uploadToStorage(file: File, upload: PresignedUpload, options: UploadOptions) {
  const { signal, onProgress } = options;
  signal.throwIfAborted();
  const body = new FormData();
  for (const [name, value] of Object.entries(upload.fields)) body.append(name, value);
  body.append("file", file); // S3 requires the file to be the last field.

  const request = new XMLHttpRequest();
  const abort = () => request.abort();
  signal.addEventListener("abort", abort, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = () => reject(new Error(options.failureMessage));
      request.upload.onprogress = event => {
        // The transfer total includes form fields and multipart boundaries.
        if (event.lengthComputable && event.total) onProgress(event.loaded / event.total);
      };
      request.onload = () => {
        if (request.status < 200 || request.status >= 300) return fail();
        onProgress(1);
        resolve();
      };
      request.onerror = fail;
      request.ontimeout = () => reject(new Error(options.timeoutMessage));
      request.onabort = () => reject(options.cancelMessage ? new Error(options.cancelMessage) : signal.reason);
      request.open("POST", upload.url);
      request.timeout = options.timeoutMs;
      request.send(body);
    });
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
