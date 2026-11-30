// Characterisation tests for the axios client (src/api/client.ts), written BEFORE the 6b-3a refactor.
// They pin what the response interceptor does today and must pass unchanged after the refactor.
// This file is .tsx only because vitest.config.ts includes src/**/*.test.tsx; it has no JSX.
// The axios transport is replaced by a scripted fake adapter, so no network is used.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AxiosError, type InternalAxiosRequestConfig } from "axios";
import { apiClient, getAccessToken, setAccessToken, setPlatformToken } from "../client";

interface Reply {
  status: number;
  data?: unknown;
}

interface Seen {
  method: string;
  url: string;
  authorization: string | undefined;
  tenant: string | undefined;
  data: unknown;
}

let seen: Seen[] = [];
const realAdapter = apiClient.defaults.adapter;
const consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];

function install(handler: (config: InternalAxiosRequestConfig, seenNow: Seen) => Promise<Reply> | Reply) {
  apiClient.defaults.adapter = async (config) => {
    const header = (name: string): string | undefined => {
      const value = config.headers.get(name);
      return value === undefined || value === null ? undefined : String(value);
    };
    const now: Seen = {
      method: String(config.method),
      url: String(config.url),
      authorization: header("Authorization"),
      tenant: header("X-Tenant-Slug"),
      data: config.data,
    };
    seen.push(now);
    const reply = await handler(config, now);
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
const calls = (url: string) => seen.filter((s) => s.url === url);

async function statusOf(promise: Promise<unknown>): Promise<number | string> {
  try {
    await promise;
    return "resolved";
  } catch (error) {
    return (error as AxiosError).response?.status ?? "no-response";
  }
}

beforeEach(() => {
  seen = [];
  setAccessToken(null);
  setPlatformToken(null);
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
  expect(printed).toEqual([]);
});

describe("401 handling", () => {
  it("a 401 triggers one refresh and one retry with the new token", async () => {
    setAccessToken("old");
    install((config) => {
      if (config.url === "/auth/refresh") return { status: 200, data: { access_token: "new" } };
      return config.headers.get("Authorization") === "Bearer new" ? { status: 200, data: { ok: true } } : { status: 401 };
    });
    const res = await apiClient.get("/things");
    expect(res.data).toEqual({ ok: true });
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(["get /things", "post /auth/refresh", "get /things"]);
    expect(seen[0].authorization).toBe("Bearer old");
    expect(seen[2].authorization).toBe("Bearer new");
    expect(getAccessToken()).toBe("new");
  });

  it("the retry sends the same method and body as the original request", async () => {
    setAccessToken("old");
    install((config) => {
      if (config.url === "/auth/refresh") return { status: 200, data: { access_token: "new" } };
      return config.headers.get("Authorization") === "Bearer new" ? { status: 200 } : { status: 401 };
    });
    await apiClient.post("/things", { name: "x" });
    const things = calls("/things");
    expect(things).toHaveLength(2);
    expect(things.map((s) => s.method)).toEqual(["post", "post"]);
    expect(things[1].data).toBe(things[0].data);
  });

  it("two parallel 401s trigger one refresh and both are retried", async () => {
    setAccessToken("old");
    const gate = deferred<void>();
    install(async (config) => {
      if (config.url === "/auth/refresh") {
        await gate.promise;
        return { status: 200, data: { access_token: "new" } };
      }
      return config.headers.get("Authorization") === "Bearer new" ? { status: 200, data: config.url } : { status: 401 };
    });
    const a = apiClient.get("/a");
    const b = apiClient.get("/b");
    await flush();
    await flush();
    expect(calls("/auth/refresh")).toHaveLength(1);
    gate.resolve();
    const [ra, rb] = await Promise.all([a, b]);
    expect([ra.data, rb.data]).toEqual(["/a", "/b"]);
    expect(calls("/auth/refresh")).toHaveLength(1);
    expect(calls("/a")).toHaveLength(2);
    expect(calls("/b")).toHaveLength(2);
    expect(calls("/a")[1].authorization).toBe("Bearer new");
    expect(calls("/b")[1].authorization).toBe("Bearer new");
    expect(getAccessToken()).toBe("new");
  });

  it("after a refresh has settled, a later 401 starts a new refresh", async () => {
    setAccessToken("old");
    let current = "server-has-rotated";
    let issued = 0;
    install((config) => {
      if (config.url === "/auth/refresh") {
        issued += 1;
        current = `new${issued}`;
        return { status: 200, data: { access_token: current } };
      }
      return config.headers.get("Authorization") === `Bearer ${current}` ? { status: 200 } : { status: 401 };
    });
    await apiClient.get("/a");
    current = "rotated-by-server";
    await apiClient.get("/b");
    expect(calls("/auth/refresh")).toHaveLength(2);
    expect(getAccessToken()).toBe("new2");
  });

  it("a request that still gets 401 after its retry is rejected without a second refresh", async () => {
    setAccessToken("old");
    let refreshes = 0;
    install((config) => {
      if (config.url !== "/auth/refresh") return { status: 401 };
      refreshes += 1;
      // Safety cap so a broken interceptor fails this test instead of looping forever.
      return refreshes > 3 ? { status: 500 } : { status: 200, data: { access_token: "new" } };
    });
    expect(await statusOf(apiClient.get("/things"))).toBe(401);
    expect(seen.map((s) => s.url)).toEqual(["/things", "/auth/refresh", "/things"]);
  });

  it("a request already flagged as retried is not refreshed", async () => {
    setAccessToken("old");
    install(() => ({ status: 401 }));
    const flagged = { _retry: true } as Record<string, unknown>;
    expect(await statusOf(apiClient.get("/things", flagged))).toBe(401);
    expect(seen).toHaveLength(1);
    expect(getAccessToken()).toBe("old");
  });

  // Current quirk, kept on purpose by 6b-3a: only the request that started the refresh is flagged as retried.
  // A request that waited for someone else's refresh is not, so a second 401 on its retry starts one more refresh.
  it("quirk: a waiting request whose retry gets 401 again causes a second refresh", async () => {
    setAccessToken("old");
    const gate = deferred<void>();
    let issued = 0;
    install(async (config) => {
      if (config.url === "/auth/refresh") {
        issued += 1;
        if (issued === 1) await gate.promise;
        return { status: 200, data: { access_token: `new${issued}` } };
      }
      const auth = config.headers.get("Authorization");
      if (config.url === "/a") return auth === "Bearer new1" ? { status: 200 } : { status: 401 };
      return auth === "Bearer new2" ? { status: 200 } : { status: 401 };
    });
    const a = apiClient.get("/a");
    const b = apiClient.get("/b");
    await flush();
    await flush();
    gate.resolve();
    const [ra, rb] = await Promise.all([a, b]);
    expect([ra.status, rb.status]).toEqual([200, 200]);
    expect(calls("/auth/refresh")).toHaveLength(2);
    expect(getAccessToken()).toBe("new2");
  });
});

describe("refresh failure", () => {
  it("clears the token, rejects the caller with the refresh error and does not loop", async () => {
    setAccessToken("old");
    install((config) => (config.url === "/auth/refresh" ? { status: 500 } : { status: 401 }));
    const error = await apiClient.get("/things").catch((e: unknown) => e as AxiosError);
    expect((error as AxiosError).response?.status).toBe(500);
    expect((error as AxiosError).config?.url).toBe("/auth/refresh");
    expect(getAccessToken()).toBeNull();
    await flush();
    expect(seen.map((s) => s.url)).toEqual(["/things", "/auth/refresh"]);
  });

  it("a refresh that itself answers 401 is not refreshed again", async () => {
    setAccessToken("old");
    install(() => ({ status: 401 }));
    expect(await statusOf(apiClient.get("/things"))).toBe(401);
    await flush();
    expect(calls("/auth/refresh")).toHaveLength(1);
    expect(getAccessToken()).toBeNull();
  });

  it("two parallel callers share the one failure: one refresh, same error, token cleared", async () => {
    setAccessToken("old");
    const gate = deferred<void>();
    install(async (config) => {
      if (config.url === "/auth/refresh") {
        await gate.promise;
        return { status: 500 };
      }
      return { status: 401 };
    });
    const a = apiClient.get("/a").catch((e: unknown) => e);
    const b = apiClient.get("/b").catch((e: unknown) => e);
    await flush();
    await flush();
    gate.resolve();
    const [ea, eb] = await Promise.all([a, b]);
    expect(ea).toBe(eb);
    expect((ea as AxiosError).response?.status).toBe(500);
    expect(calls("/auth/refresh")).toHaveLength(1);
    expect(calls("/a")).toHaveLength(1);
    expect(calls("/b")).toHaveLength(1);
    expect(getAccessToken()).toBeNull();
  });

  it("a failed refresh does not block the next one", async () => {
    setAccessToken("old");
    let refreshes = 0;
    install((config) => {
      if (config.url === "/auth/refresh") {
        refreshes += 1;
        return refreshes === 1 ? { status: 500 } : { status: 200, data: { access_token: "new" } };
      }
      return config.headers.get("Authorization") === "Bearer new" ? { status: 200 } : { status: 401 };
    });
    expect(await statusOf(apiClient.get("/a"))).toBe(500);
    setAccessToken("old-again");
    expect((await apiClient.get("/b")).status).toBe(200);
    expect(refreshes).toBe(2);
  });
});

describe("routes that are never refreshed", () => {
  it.each(["/auth/login", "/auth/register", "/auth/refresh", "/platform/auth/login"])(
    "a 401 on %s passes through: one call, token untouched",
    async (url) => {
      setAccessToken("old");
      install(() => ({ status: 401 }));
      expect(await statusOf(apiClient.post(url, {}))).toBe(401);
      expect(seen).toHaveLength(1);
      expect(getAccessToken()).toBe("old");
    }
  );
});

describe("errors that are not a 401 pass through untouched", () => {
  it.each([400, 403, 404, 409, 422, 429, 500, 503])("status %i", async (status) => {
    setAccessToken("old");
    install(() => ({ status, data: { detail: "x" } }));
    const error = await apiClient.get("/things").catch((e: unknown) => e as AxiosError);
    expect((error as AxiosError).response?.status).toBe(status);
    expect((error as AxiosError).response?.data).toEqual({ detail: "x" });
    expect(seen).toHaveLength(1);
    expect(getAccessToken()).toBe("old");
  });

  it("a network error (no response) is rejected as is", async () => {
    setAccessToken("old");
    install(() => {
      throw new AxiosError("Network Error", AxiosError.ERR_NETWORK);
    });
    const error = await apiClient.get("/things").catch((e: unknown) => e as AxiosError);
    expect((error as AxiosError).code).toBe(AxiosError.ERR_NETWORK);
    expect(seen).toHaveLength(1);
    expect(getAccessToken()).toBe("old");
  });
});

describe("headers", () => {
  it("a tenant request carries the bearer token, the tenant slug and X-Requested-With", async () => {
    setAccessToken("tok");
    let xrw: unknown;
    install((config) => {
      xrw = config.headers.get("X-Requested-With");
      return { status: 200 };
    });
    await apiClient.get("/things");
    expect(seen[0].authorization).toBe("Bearer tok");
    expect(seen[0].tenant).toBe("beta");
    expect(xrw).toBe("XMLHttpRequest");
  });

  it("no token means no Authorization header", async () => {
    install(() => ({ status: 200 }));
    await apiClient.get("/things");
    expect(seen[0].authorization).toBeUndefined();
    expect(seen[0].tenant).toBe("beta");
  });

  it("a /platform request uses the platform token and sends no tenant slug", async () => {
    setAccessToken("tenant-tok");
    setPlatformToken("platform-tok");
    install(() => ({ status: 200 }));
    await apiClient.get("/platform/tenants");
    expect(seen[0].authorization).toBe("Bearer platform-tok");
    expect(seen[0].tenant).toBeUndefined();
  });

  it("the refresh request itself carries the old token, the tenant slug and the cookie flag", async () => {
    setAccessToken("old");
    let withCredentials: unknown;
    install((config) => {
      if (config.url === "/auth/refresh") {
        withCredentials = config.withCredentials;
        return { status: 200, data: { access_token: "new" } };
      }
      return config.headers.get("Authorization") === "Bearer new" ? { status: 200 } : { status: 401 };
    });
    await apiClient.get("/things");
    const refresh = calls("/auth/refresh")[0];
    expect(refresh.method).toBe("post");
    expect(refresh.authorization).toBe("Bearer old");
    expect(refresh.tenant).toBe("beta");
    expect(withCredentials).toBe(true);
  });

  it("the retry carries the tenant slug again", async () => {
    setAccessToken("old");
    install((config) => {
      if (config.url === "/auth/refresh") return { status: 200, data: { access_token: "new" } };
      return config.headers.get("Authorization") === "Bearer new" ? { status: 200 } : { status: 401 };
    });
    await apiClient.get("/things");
    expect(calls("/things").map((s) => s.tenant)).toEqual(["beta", "beta"]);
  });
});
