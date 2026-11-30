// Tests of the production wiring of the stream client (step 6b-3b). .tsx only because vitest.config.ts includes
// src/**/*.test.tsx; there is no JSX here. fetch is a stub and the axios transport is a scripted fake adapter: no network.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AxiosError, type InternalAxiosRequestConfig } from "axios";

const CONVERSATION_ID = "6f84fb23-8299-4628-a686-20fbb42514cd";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DONE = '{"outcome":"answered","partial":false,"usage":{"prompt_tokens":1,"completion_tokens":1,"estimated":false},"latency_ms":{"first_token":1,"total":1}}';
const WIRE =
  'event: meta\ndata: {"message_id":"a","user_message_id":"b","route":"rag","language":"en"}\n\n' +
  'event: token\ndata: {"text":"Hi"}\n\n' +
  `event: done\ndata: ${DONE}\n\n`;

interface Call {
  url: string;
  init: RequestInit;
}

let calls: Call[] = [];
let responders: Array<() => Response> = [];

function stubFetch() {
  calls = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    const next = responders[calls.length - 1];
    if (!next) return Promise.reject(new Error("unexpected extra request"));
    return Promise.resolve(next());
  });
}

const eventStream = () => new Response(WIRE, { status: 200, headers: { "content-type": "text/event-stream" } });
const unauthorized = () =>
  new Response(JSON.stringify({ detail: { code: "invalid_token", message: "Token expired." } }), { status: 401, headers: { "content-type": "application/json" } });

const headerOf = (call: Call, name: string): string | undefined => {
  const h = call.init.headers as Record<string, string>;
  const key = Object.keys(h).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : h[key];
};

async function load() {
  const client = await import("@/api/client");
  const binding = await import("../stream/streamClientBinding");
  return { client, binding };
}

describe("stream client binding", () => {
  beforeEach(() => {
    vi.resetModules();
    stubFetch();
    localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("sends the Bearer token and X-Tenant-Slug that axios would send, to the URL axios would use", async () => {
    const { client, binding } = await load();
    client.setAccessToken("tok-1");
    localStorage.setItem("tenant_slug", "beta");
    responders = [eventStream];

    const result = await binding.startChatTurn({ conversationId: CONVERSATION_ID, text: "What is a prop?" }, { onAction: () => undefined }).result;
    expect(result.kind).toBe("finished");

    // What axios builds for the same route, with the same token and tenant.
    let axiosConfig: InternalAxiosRequestConfig | undefined;
    client.apiClient.defaults.adapter = async (config) => {
      axiosConfig = config;
      return { data: {}, status: 200, statusText: "", headers: {}, config };
    };
    const path = `/chat/conversations/${CONVERSATION_ID}/messages`;
    await client.apiClient.post(path, { content: "x" });
    expect(axiosConfig).toBeDefined();

    const call = calls[0];
    expect(call.url).toBe(client.apiClient.getUri({ url: path }));
    expect(call.url).toBe(`/api/v1${path}`);
    expect(headerOf(call, "Authorization")).toBe("Bearer tok-1");
    expect(headerOf(call, "Authorization")).toBe(String(axiosConfig?.headers.get("Authorization")));
    expect(headerOf(call, "X-Tenant-Slug")).toBe("beta");
    expect(headerOf(call, "X-Tenant-Slug")).toBe(String(axiosConfig?.headers.get("X-Tenant-Slug")));
    expect(headerOf(call, "X-Requested-With")).toBe(String(axiosConfig?.headers.get("X-Requested-With")));
    expect(headerOf(call, "Accept")).toBe("text/event-stream");
    expect(headerOf(call, "Content-Type")).toBe("application/json");
    expect(call.init.method).toBe("POST");
    // The same credentials mode as the axios instance (withCredentials: true).
    expect(client.apiClient.defaults.withCredentials).toBe(true);
    expect(call.init.credentials).toBe("include");
  });

  it("uses VITE_API_URL like the axios instance when it is set", async () => {
    vi.stubEnv("VITE_API_URL", "http://localhost:8000/api/v1/");
    const { client, binding } = await load();
    client.setAccessToken("tok-1");
    responders = [eventStream];
    await binding.startChatTurn({ conversationId: CONVERSATION_ID, text: "q?" }, { onAction: () => undefined }).result;
    const path = `/chat/conversations/${CONVERSATION_ID}/messages`;
    expect(calls[0].url).toBe(client.apiClient.getUri({ url: path }));
    expect(calls[0].url).toBe(`http://localhost:8000/api/v1${path}`);
  });

  it("makes a UUID client_request_id with crypto.randomUUID and puts it in the body and on the handle", async () => {
    const { client, binding } = await load();
    client.setAccessToken("tok-1");
    responders = [eventStream];
    const handle = binding.startChatTurn({ conversationId: CONVERSATION_ID, text: "q?" }, { onAction: () => undefined });
    expect(handle.clientRequestId).toMatch(UUID_RE);
    await handle.result;
    expect(JSON.parse(String(calls[0].init.body)).client_request_id).toBe(handle.clientRequestId);
  });

  it("a 401 uses the real single-flight refresh, then retries once with the new token and the same id", async () => {
    const { client, binding } = await load();
    client.setAccessToken("tok-OLD");
    const refreshSeen: string[] = [];
    client.apiClient.defaults.adapter = async (config) => {
      refreshSeen.push(`${config.method} ${config.url} ${String(config.headers.get("Authorization"))}`);
      return { data: { access_token: "tok-NEW" }, status: 200, statusText: "", headers: {}, config };
    };
    responders = [unauthorized, eventStream];
    const handle = binding.startChatTurn({ conversationId: CONVERSATION_ID, text: "q?" }, { onAction: () => undefined });
    const result = await handle.result;
    expect(result.kind).toBe("finished");
    expect(refreshSeen).toEqual(["post /auth/refresh Bearer tok-OLD"]);
    expect(calls).toHaveLength(2);
    expect(headerOf(calls[1], "Authorization")).toBe("Bearer tok-NEW");
    expect(JSON.parse(String(calls[1].init.body)).client_request_id).toBe(handle.clientRequestId);
    expect(client.getAccessToken()).toBe("tok-NEW");
  });

  it("a failed refresh ends as auth_expired; the old token (held by the raw axios error) is not kept anywhere", async () => {
    const consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    const { client, binding } = await load();
    client.setAccessToken("tok-SECRET-OLD");
    client.apiClient.defaults.adapter = async (config) => {
      const response = { data: { detail: "no" }, status: 401, statusText: "", headers: {}, config };
      throw new AxiosError("Request failed with status code 401", AxiosError.ERR_BAD_REQUEST, config, null, response);
    };
    responders = [unauthorized];
    const result = await binding.startChatTurn({ conversationId: CONVERSATION_ID, text: "q?" }, { onAction: () => undefined }).result;
    expect(result.kind).toBe("auth_expired");
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain("tok-SECRET-OLD");
    expect(client.getAccessToken()).toBeNull();
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
    consoleSpies.forEach((s) => s.mockRestore());
  });

  it("delivers actions and supports abort through the binding", async () => {
    const { client, binding } = await load();
    client.setAccessToken("tok-1");
    responders = [eventStream];
    const names: string[] = [];
    const handle = binding.startChatTurn(
      { conversationId: CONVERSATION_ID, text: "q?" },
      { onAction: (a) => names.push(a.type === "event" ? a.event.name : a.type) },
    );
    await handle.result;
    expect(names).toEqual(["meta", "token", "done"]);
    handle.abort();
    expect((await handle.result).kind).toBe("finished");
  });
});
