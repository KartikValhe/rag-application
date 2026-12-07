// The pure rules of the test guard (no Playwright import, so node:test can check them). See fixtures.ts for how they are used.

export interface SeenMessage {
  type: string;
  text: string;
  url: string;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isLocalHost(hostname: string): boolean {
  return LOCAL_HOSTS.has(hostname) || hostname.endsWith(".localhost");
}

/** Is this a web request (http, https, ws, wss) to a host that is not this machine? Other schemes (data:, blob:) never leave the page. */
export function isOffsite(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol)) return false;
  return !isLocalHost(url.hostname);
}

/**
 * Does this console message fail the test? Every error and warning does (there is no allow-list of warnings since step 6b-12d), except:
 *  - the browser's own line for an HTTP error status ("Failed to load resource: ... status of 429") when the test said it provokes
 *    that status on purpose, and the 401 of the boot probe (POST /auth/refresh before anyone is signed in, 401 by design).
 */
export function isFailure(message: SeenMessage, allowedStatuses: ReadonlySet<number>): boolean {
  const status = /Failed to load resource: the server responded with a status of (\d{3})/.exec(message.text);
  if (status !== null) {
    const code = Number(status[1]);
    if (code === 401 && message.url.includes("/auth/refresh")) return false;
    return !allowedStatuses.has(code);
  }
  return message.type === "error" || message.type === "warning";
}
