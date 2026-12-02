// Pure settings of the Vite dev server (step 6b-11). vite.config.ts only calls these functions.
// No import.meta.env, no alias, no network: node:test imports this file directly.
//
// Two optional overrides, both for `npm run dev` only (a production build never reads them):
//   VITE_DEV_ALLOWED_HOSTS  comma-separated extra host names for Vite's host check (for example acme.192.168.1.23.nip.io)
//   VITE_DEV_PROXY_TARGET   where /api is proxied to (default http://localhost:8000); localhost or a private address only
// A bad value is ignored with one plain message that never repeats the value.

export const ENV_ALLOWED_HOSTS = "VITE_DEV_ALLOWED_HOSTS";
export const ENV_PROXY_TARGET = "VITE_DEV_PROXY_TARGET";

export const DEFAULT_ALLOWED_HOSTS: readonly string[] = [".localhost"];
export const DEFAULT_PROXY_TARGET = "http://localhost:8000";

/** Idle time (no byte) after which the dev proxy gives up. Above the 60 s server cap and the 70 s of the brief; the 15 s heartbeat resets it. */
export const STREAM_PROXY_TIMEOUT_MS = 120_000;

const MAX_ENTRIES = 20;
const MAX_LIST_CHARS = 2048;
const MAX_NAME_CHARS = 253;
const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

// ── allowed hosts ────────────────────────────────────────────────────────────────────────────────────

/**
 * One host entry: host-name characters only, lower-cased, and optionally ONE leading dot (Vite's "this name and every
 * subdomain"). A leading dot needs at least two labels, so ".com" can never open a whole top-level domain to a
 * DNS-rebinding page. Returns the normalised entry or null.
 */
export function validateHostEntry(entry: unknown): string | null {
  if (typeof entry !== "string" || entry.length > MAX_NAME_CHARS + 1 + 2) return null;
  const text = entry.trim().toLowerCase();
  if (text === "") return null;
  const suffix = text.startsWith(".");
  const name = suffix ? text.slice(1) : text;
  if (name === "" || name.length > MAX_NAME_CHARS) return null;
  const labels = name.split(".");
  if (!labels.every((label) => LABEL_RE.test(label))) return null;
  if (suffix && labels.length < 2) return null;
  return text;
}

/** The extra hosts from the variable. `message` is one line naming only entry numbers (1-based), or null. */
export function parseAllowedHosts(raw: unknown): { hosts: string[]; message: string | null } {
  if (typeof raw !== "string" || raw.trim() === "") return { hosts: [], message: null };
  if (raw.length > MAX_LIST_CHARS) {
    return { hosts: [], message: `${ENV_ALLOWED_HOSTS} ignored: the value is too long (more than ${MAX_LIST_CHARS} characters).` };
  }
  const hosts: string[] = [];
  const rejected: number[] = [];
  raw.split(",").forEach((piece, index) => {
    if (piece.trim() === "") return; // an empty entry (a trailing comma) is skipped quietly
    const number = index + 1;
    const host = hosts.length >= MAX_ENTRIES ? null : validateHostEntry(piece);
    if (host === null) rejected.push(number);
    else if (!hosts.includes(host) && !DEFAULT_ALLOWED_HOSTS.includes(host)) hosts.push(host);
  });
  if (rejected.length === 0) return { hosts, message: null };
  const shown = rejected.slice(0, 10).join(", ") + (rejected.length > 10 ? ", ..." : "");
  return {
    hosts,
    message: `${ENV_ALLOWED_HOSTS}: ignored invalid ${rejected.length === 1 ? "entry" : "entries"} (entry number${rejected.length === 1 ? "" : "s"} ${shown}). Use plain host names (letters, digits, hyphens and dots; one leading dot allowed, for example .nip.io); no scheme, port, wildcard or space; at most ${MAX_ENTRIES} entries.`,
  };
}

// ── proxy target ─────────────────────────────────────────────────────────────────────────────────────

function isPrivateIPv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (m === null) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a === 127) return true; // loopback
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function isLocalOrPrivateHost(hostname: string): boolean {
  if (hostname === "localhost") return true;
  if (isPrivateIPv4(hostname)) return true;
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    const v6 = hostname.slice(1, -1);
    if (v6 === "::1") return true;
    return /^f[cd][0-9a-f]{2}:/.test(v6); // unique local addresses, fc00::/7
  }
  return false;
}

/** The URL of the API to proxy to: http or https, localhost or a private address, an origin only. Reasons are fixed texts. */
export function checkProxyTarget(raw: unknown): { ok: true; origin: string } | { ok: false; reason: string } {
  const reason = `${ENV_PROXY_TARGET} ignored: it must be an http or https URL to localhost or a private network address, without a user name, path or query. The default is used.`;
  if (typeof raw !== "string" || raw.length > 2048) return { ok: false, reason };
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, reason };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason };
  if (url.username !== "" || url.password !== "") return { ok: false, reason };
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") return { ok: false, reason };
  if (!isLocalOrPrivateHost(url.hostname)) return { ok: false, reason };
  return { ok: true, origin: url.origin };
}

// ── the settings ─────────────────────────────────────────────────────────────────────────────────────

export interface DevServerSettings {
  allowedHosts: string[];
  proxyTarget: string;
  changeOrigin: false;
  timeoutMs: number;
  proxyTimeoutMs: number;
  /** Plain startup messages (at most two). Never hold a value from the environment. */
  messages: string[];
}

export function buildDevServerSettings(env: Record<string, string | undefined>): DevServerSettings {
  const messages: string[] = [];
  const hosts = parseAllowedHosts(env[ENV_ALLOWED_HOSTS]);
  if (hosts.message !== null) messages.push(hosts.message);

  let proxyTarget = DEFAULT_PROXY_TARGET;
  const rawTarget = env[ENV_PROXY_TARGET];
  if (typeof rawTarget === "string" && rawTarget.trim() !== "") {
    const checked = checkProxyTarget(rawTarget);
    if (checked.ok) proxyTarget = checked.origin;
    else messages.push(checked.reason);
  }
  return {
    allowedHosts: [...DEFAULT_ALLOWED_HOSTS, ...hosts.hosts],
    proxyTarget,
    // The backend must see the browser's own Host header: the tenant comes from the subdomain.
    changeOrigin: false,
    timeoutMs: STREAM_PROXY_TIMEOUT_MS,
    proxyTimeoutMs: STREAM_PROXY_TIMEOUT_MS,
    messages,
  };
}

// ── the stream rules of the proxy ────────────────────────────────────────────────────────────────────

export function isEventStream(contentType: unknown): boolean {
  return typeof contentType === "string" && /^\s*text\/event-stream\s*(;|$)/i.test(contentType);
}

// The few members of Node's request, response and socket that the stream rules use (so no Node or Vite types are needed here).
interface RequestLike {
  getHeader(name: string): unknown;
  setHeader(name: string, value: string): unknown;
}
interface IncomingLike {
  headers: Record<string, string | string[] | undefined>;
}
interface ResponseLike {
  setHeader(name: string, value: string): unknown;
  socket?: { setNoDelay?: (noDelay: boolean) => unknown } | null;
}
interface ProxyEmitterLike {
  on(event: "proxyReq", handler: (proxyReq: RequestLike, req: IncomingLike) => void): unknown;
  on(event: "proxyRes", handler: (proxyRes: IncomingLike, req: IncomingLike, res: ResponseLike) => void): unknown;
}

/** A request that asks for an event stream is sent to the API uncompressed: a gzip stream is delivered in blocks, not event by event. */
export function prepareStreamRequest(proxyReq: RequestLike, req: IncomingLike): void {
  const accept = req.headers["accept"];
  const text = Array.isArray(accept) ? accept.join(",") : accept;
  if (typeof text === "string" && /text\/event-stream/i.test(text)) proxyReq.setHeader("Accept-Encoding", "identity");
}

/** An event-stream answer is marked "do not buffer" for any proxy further on, and small writes leave at once. */
export function prepareStreamResponse(proxyRes: IncomingLike, res: ResponseLike): void {
  const type = proxyRes.headers["content-type"];
  if (!isEventStream(Array.isArray(type) ? type[0] : type)) return;
  res.setHeader("X-Accel-Buffering", "no");
  res.socket?.setNoDelay?.(true);
}

/** The options of the /api proxy: the target, the old changeOrigin value, the stream timeouts and the stream rules. */
export function createProxyOptions(settings: DevServerSettings) {
  return {
    target: settings.proxyTarget,
    changeOrigin: settings.changeOrigin,
    // Read timeouts. Without a value Node has none; stating one keeps the rule in one visible place.
    timeout: settings.timeoutMs,
    proxyTimeout: settings.proxyTimeoutMs,
    configure: (proxy: ProxyEmitterLike) => {
      proxy.on("proxyReq", (proxyReq, req) => prepareStreamRequest(proxyReq, req));
      proxy.on("proxyRes", (proxyRes, _req, res) => prepareStreamResponse(proxyRes, res));
    },
  };
}
