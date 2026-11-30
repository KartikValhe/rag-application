// Production wiring of the stream client: the real fetch, the real single-flight refresh, the token and tenant
// helpers of src/api/client.ts, and the base URL of the axios instance. This file may use the @/ alias and the
// browser; the logic is in streamClient.ts, which is tested without them.
import { apiClient, getAccessToken, getTenantSlug, refreshAccessToken } from "@/api/client";
import { createStreamClient } from "./streamClient.ts";

/** A random v4 UUID. crypto.randomUUID needs a secure context; getRandomValues works on a plain-http LAN address too. */
export function newClientRequestId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const streamClient = createStreamClient({
  // Looked up at call time so a test can replace the global.
  fetch: (url, init) => globalThis.fetch(url, init),
  // Same value the axios instance uses: VITE_API_URL, else "/api/v1".
  baseUrl: apiClient.defaults.baseURL ?? "/api/v1",
  getAccessToken,
  refreshAccessToken,
  getTenantSlug,
  scheduler: {
    setTimeout: (callback, ms) => window.setTimeout(callback, ms),
    clearTimeout: (handle) => window.clearTimeout(handle as number),
  },
  newRequestId: newClientRequestId,
  // The axios instance has withCredentials: true, which is "include".
  credentials: "include",
});

export const startChatTurn = streamClient.startTurn;
