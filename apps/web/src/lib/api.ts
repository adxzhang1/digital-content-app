import { publicConfig } from "./config";

const baseUrl = publicConfig.apiBaseUrl.replace(/\/+$/, "");

export type ApiOptions = Pick<RequestInit,
  "method" | "signal" | "cache" | "credentials" | "redirect" | "referrerPolicy"
> & {
  token?: string;
  body?: object;
  timeoutMs?: number;
};

// Features choose the session and interpret the response. Only send JSON
// and tokens to the configured API. Signed storage uploads use upload.ts.
export function apiFetch(path: string, options: ApiOptions = {}) {
  if (!path.startsWith("/")) throw new Error("An API path must start with /.");
  const { token, body, timeoutMs, ...init } = options;
  if (timeoutMs !== undefined) {
    const deadline = AbortSignal.timeout(timeoutMs);
    init.signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
  }

  return fetch(baseUrl + path, {
    cache: token ? "no-store" : "default",
    ...init,
    headers: {
      ...(token && { authorization: "Bearer " + token }),
      ...(body && { "content-type": "application/json" }),
    },
    body: body && JSON.stringify(body),
  });
}
