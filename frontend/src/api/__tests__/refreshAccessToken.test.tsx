// Tests for the exported single-flight refreshAccessToken() in src/api/client.ts (6b-3a).
// .tsx only because vitest.config.ts includes src/**/*.test.tsx; no JSX here.
// The axios transport is a scripted fake adapter, so no network is used.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AxiosError, type InternalAxiosRequestConfig } from "axios";
import { apiClient, getAccessToken, refreshAccessToken, setAccessToken } from "../client";

interface Reply {
  status: number;
  data?: unknown;
}

interface Seen {
  method: string;
  url: string;
  authorization: string | undefined;
  tenant: string | undefined;
}

const OLD_TOKEN = "OLD.token.value-1234";
const NEW_TOKEN = "NEW.token.value-5678";

let seen: Seen[] = [];
const realAdapter = apiClient.defaults.adapter;
const consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];

function install(handler: (config: InternalAxiosRequestConfig) => Promise<Reply> | Reply) {
  apiClient.defaults.adapter = async (config) => {
    const header = (name: string): string | undefined => {
      const value = config.headers.get(name);
      return value === undefined || value === null ? undefined : String(value);
    };
    seen.push({
      method: String(config.method),
      url: String(config.url),
      authorization: header("Authorization"),
      tenant: header("X-Tenant-Slug"),
    });
    const reply = await handler(config);
    const response = { data: reply.data, status: reply.status, statusText: "", headers: {}, config };
    if (reply.status >= 200 && reply.status < 300) return response;
    throw new AxiosError(`status ${reply.status}`, AxiosError.ERR_BAD_REQUEST, config, null, response);
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));
const refreshCalls = () => seen.filter((s) => s.url === "/auth/refresh");

// Holds the refresh open until the test releases it, so callers can pile up.
function gatedRefresh(reply: Reply) {
  const gate = deferred<void>();
  install(async (config) => {
    if (config.url === "/auth/refresh") {
      await gate.promise;
      return reply;
    }
    return { status: 200 };
  });
  return gate;
}

beforeEach(() => {
  seen = [];
  setAccessToken(OLD_TOKEN);
  localStorage.setItem("tenant_slug", "beta");
  for (const name of ["log", "info", "warn", "error", "debug"] as const) {
    consoleSpies.push(vi.spyOn(console, name).mockImplementation(() => undefined));
  }
});

afterEach(async () => {
  await flush();
  const printed = consoleSpies.flatMap((spy) => spy.mock.calls);
  apiClient.defaults.adapter = realAdapter;
  consoleSpies.splice(0).forEach((spy) => spy.mockRestore());
  localStorage.clear();
  setAccessToken(null);
  // No console output at all, and no token anywhere in what was printed.
  expect(printed).toEqual([]);
});

describe("success", () => {
  it("resolves with the new token and stores it", async () => {
    install(() => ({ status: 200, data: { access_token: NEW_TOKEN } }));
    await expect(refreshAccessToken()).resolves.toBe(NEW_TOKEN);
    expect(getAccessToken()).toBe(NEW_TOKEN);
    expect(refreshCalls()).toHaveLength(1);
  });

  it("sends POST /auth/refresh the way the interceptor did: old bearer, tenant slug, cookies", async () => {
    let withCredentials: unknown;
    install((config) => {
      withCredentials = config.withCredentials;
      return { status: 200, data: { access_token: NEW_TOKEN } };
    });
    await refreshAccessToken();
    expect(seen).toEqual([{ method: "post", url: "/auth/refresh", authorization: `Bearer ${OLD_TOKEN}`, tenant: "beta" }]);
    expect(withCredentials).toBe(true);
  });

  it("two parallel calls make one network refresh and both get the new token", async () => {
    const gate = gatedRefresh({ status: 200, data: { access_token: NEW_TOKEN } });
    const a = refreshAccessToken();
    const b = refreshAccessToken();
    await flush();
    expect(refreshCalls()).toHaveLength(1);
    gate.resolve();
    await expect(Promise.all([a, b])).resolves.toEqual([NEW_TOKEN, NEW_TOKEN]);
    expect(refreshCalls()).toHaveLength(1);
    expect(getAccessToken()).toBe(NEW_TOKEN);
  });

  it("five calls spread over the flight still make one refresh", async () => {
    const gate = gatedRefresh({ status: 200, data: { access_token: NEW_TOKEN } });
    const first = refreshAccessToken();
    await flush();
    const later = [refreshAccessToken(), refreshAccessToken()];
    await flush();
    later.push(refreshAccessToken(), refreshAccessToken());
    gate.resolve();
    await expect(Promise.all([first, ...later])).resolves.toEqual(Array(5).fill(NEW_TOKEN));
    expect(refreshCalls()).toHaveLength(1);
  });

  it("after the refresh settles, a later call starts a new refresh", async () => {
    let issued = 0;
    install(() => {
      issued += 1;
      return { status: 200, data: { access_token: `token-${issued}` } };
    });
    await expect(refreshAccessToken()).resolves.toBe("token-1");
    await expect(refreshAccessToken()).resolves.toBe("token-2");
    expect(refreshCalls()).toHaveLength(2);
    expect(getAccessToken()).toBe("token-2");
    expect(refreshCalls()[1].authorization).toBe("Bearer token-1");
  });

  it("a call made from inside a settled caller's continuation starts a new refresh", async () => {
    let issued = 0;
    install(() => {
      issued += 1;
      return { status: 200, data: { access_token: `token-${issued}` } };
    });
    const second = await refreshAccessToken().then(() => refreshAccessToken());
    expect(second).toBe("token-2");
    expect(refreshCalls()).toHaveLength(2);
  });
});

describe("failure", () => {
  it("rejects with the refresh error and clears the token", async () => {
    install(() => ({ status: 401 }));
    const error = await refreshAccessToken().catch((e: unknown) => e as AxiosError);
    expect((error as AxiosError).response?.status).toBe(401);
    expect(getAccessToken()).toBeNull();
    expect(refreshCalls()).toHaveLength(1);
  });

  it("every waiting caller sees the same failure and only one refresh is made", async () => {
    const gate = gatedRefresh({ status: 500 });
    const callers = [refreshAccessToken(), refreshAccessToken(), refreshAccessToken()].map((p) => p.catch((e: unknown) => e));
    await flush();
    gate.resolve();
    const errors = await Promise.all(callers);
    expect(errors[0]).toBeInstanceOf(AxiosError);
    expect(errors[1]).toBe(errors[0]);
    expect(errors[2]).toBe(errors[0]);
    expect(refreshCalls()).toHaveLength(1);
    expect(getAccessToken()).toBeNull();
  });

  it("the logout happens once for the flight: a login landing right after is not wiped by the other waiters", async () => {
    const gate = gatedRefresh({ status: 401 });
    const first = refreshAccessToken().catch(() => {
      setAccessToken("fresh-login-token");
    });
    const others = [refreshAccessToken().catch(() => undefined), refreshAccessToken().catch(() => undefined)];
    await flush();
    gate.resolve();
    await Promise.all([first, ...others]);
    await flush();
    expect(getAccessToken()).toBe("fresh-login-token");
  });

  it("does not loop: a failed refresh is not refreshed again and nothing else is requested", async () => {
    install(() => ({ status: 401 }));
    await refreshAccessToken().catch(() => undefined);
    await flush();
    expect(seen.map((s) => s.url)).toEqual(["/auth/refresh"]);
  });

  it("a later call after a failure starts a new refresh with no stale Authorization", async () => {
    let calls = 0;
    install(() => {
      calls += 1;
      return calls === 1 ? { status: 500 } : { status: 200, data: { access_token: NEW_TOKEN } };
    });
    await refreshAccessToken().catch(() => undefined);
    await expect(refreshAccessToken()).resolves.toBe(NEW_TOKEN);
    expect(refreshCalls()).toHaveLength(2);
    expect(refreshCalls()[1].authorization).toBeUndefined();
    expect(getAccessToken()).toBe(NEW_TOKEN);
  });

  it("a network error rejects and clears the token", async () => {
    install(() => {
      throw new AxiosError("Network Error", AxiosError.ERR_NETWORK);
    });
    const error = await refreshAccessToken().catch((e: unknown) => e as AxiosError);
    expect((error as AxiosError).code).toBe(AxiosError.ERR_NETWORK);
    expect(getAccessToken()).toBeNull();
  });

  it.each([
    ["no access_token field", {}],
    ["an empty access_token", { access_token: "" }],
    ["a non-string access_token", { access_token: 42 }],
    ["no body", undefined],
  ])("a 200 with %s is a failure: rejects, clears the token, no token text in the message", async (_label, data) => {
    install(() => ({ status: 200, data }));
    const error = await refreshAccessToken().catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain(OLD_TOKEN);
    expect(getAccessToken()).toBeNull();
  });
});

describe("tokens never leak", () => {
  it("the failure message and stack contain no token and nothing is printed", async () => {
    install(() => ({ status: 401, data: { detail: "expired" } }));
    const error = (await refreshAccessToken().catch((e: unknown) => e)) as AxiosError;
    expect(error.message).not.toContain(OLD_TOKEN);
    expect(String(error.stack)).not.toContain(OLD_TOKEN);
    expect(String(error)).not.toContain(OLD_TOKEN);
    // console spies are asserted empty in afterEach
  });

  it("the new token is not in any message of a later failure either", async () => {
    install(() => ({ status: 200, data: { access_token: NEW_TOKEN } }));
    await refreshAccessToken();
    install(() => ({ status: 500 }));
    const error = (await refreshAccessToken().catch((e: unknown) => e)) as AxiosError;
    expect(error.message).not.toContain(NEW_TOKEN);
    expect(String(error.stack)).not.toContain(NEW_TOKEN);
  });
});

describe("shared with the axios interceptor", () => {
  it("a direct call while an interceptor refresh is in flight shares it", async () => {
    const gate = deferred<void>();
    install(async (config) => {
      if (config.url === "/auth/refresh") {
        await gate.promise;
        return { status: 200, data: { access_token: NEW_TOKEN } };
      }
      return config.headers.get("Authorization") === `Bearer ${NEW_TOKEN}` ? { status: 200 } : { status: 401 };
    });
    const viaAxios = apiClient.get("/things");
    await flush();
    await flush();
    expect(refreshCalls()).toHaveLength(1);
    const direct = refreshAccessToken();
    gate.resolve();
    await expect(direct).resolves.toBe(NEW_TOKEN);
    expect((await viaAxios).status).toBe(200);
    expect(refreshCalls()).toHaveLength(1);
  });

  it("an interceptor 401 while a direct refresh is in flight shares it", async () => {
    const gate = deferred<void>();
    install(async (config) => {
      if (config.url === "/auth/refresh") {
        await gate.promise;
        return { status: 200, data: { access_token: NEW_TOKEN } };
      }
      return config.headers.get("Authorization") === `Bearer ${NEW_TOKEN}` ? { status: 200 } : { status: 401 };
    });
    const direct = refreshAccessToken();
    await flush();
    const viaAxios = apiClient.get("/things");
    await flush();
    await flush();
    gate.resolve();
    await direct;
    expect((await viaAxios).status).toBe(200);
    expect(refreshCalls()).toHaveLength(1);
    expect(seen.filter((s) => s.url === "/things").map((s) => s.authorization)).toEqual([`Bearer ${OLD_TOKEN}`, `Bearer ${NEW_TOKEN}`]);
  });

  it("a failed direct refresh and a waiting interceptor request both fail, with one refresh", async () => {
    const gate = deferred<void>();
    install(async (config) => {
      if (config.url === "/auth/refresh") {
        await gate.promise;
        return { status: 500 };
      }
      return { status: 401 };
    });
    const direct = refreshAccessToken().catch((e: unknown) => e);
    await flush();
    const viaAxios = apiClient.get("/things").catch((e: unknown) => e);
    await flush();
    gate.resolve();
    const [a, b] = await Promise.all([direct, viaAxios]);
    expect((a as AxiosError).response?.status).toBe(500);
    expect(b).toBe(a);
    expect(refreshCalls()).toHaveLength(1);
    expect(getAccessToken()).toBeNull();
  });
});
