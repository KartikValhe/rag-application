// User lifecycle API (Activate / Deactivate / Delete): every function is checked by its FINAL url and method,
// the 204 empty body of DELETE is handled, and the seven lifecycle error codes have plain-English messages.
// Contract: docs/api/phase4.md section 7.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import axios, { type AxiosAdapter, type InternalAxiosRequestConfig } from "axios";
import { apiClient } from "@/api/client";
import { adminApi } from "@/api/admin";
import { getFriendlyError } from "@/api/errorMessages";

const ID = "6f1c0d52-0f7e-4c2e-9a53-3a2f5b1f1d11";
const USER = { id: ID, email: "t@school.example", full_name: "Asha Rao", is_admin: false, status: "active", created_at: "2026-12-08T09:30:00Z" };

let originalAdapter: typeof apiClient.defaults.adapter;
let seen: InternalAxiosRequestConfig[] = [];

function answerWith(status: number, data: unknown) {
  const adapter: AxiosAdapter = async (config) => {
    seen.push(config);
    return { data, status, statusText: String(status), headers: {}, config };
  };
  apiClient.defaults.adapter = adapter;
}

beforeEach(() => {
  seen = [];
  originalAdapter = apiClient.defaults.adapter;
});
afterEach(() => {
  apiClient.defaults.adapter = originalAdapter;
});

describe("adminApi user lifecycle: final url and method", () => {
  it("deactivateUser sends PATCH /api/v1/admin/users/{id}/deactivate", async () => {
    answerWith(200, { ...USER, status: "deactivated" });
    const res = await adminApi.deactivateUser(ID);
    expect(seen).toHaveLength(1);
    expect(seen[0].method?.toLowerCase()).toBe("patch");
    expect(axios.getUri(seen[0])).toBe(`/api/v1/admin/users/${ID}/deactivate`);
    expect(res.status).toBe("deactivated");
  });

  it("activateUser sends POST /api/v1/admin/users/{id}/activate with no body", async () => {
    answerWith(200, { ...USER, status: "active" });
    const res = await adminApi.activateUser(ID);
    expect(seen).toHaveLength(1);
    expect(seen[0].method?.toLowerCase()).toBe("post");
    expect(axios.getUri(seen[0])).toBe(`/api/v1/admin/users/${ID}/activate`);
    expect(seen[0].data).toBeUndefined();
    expect(res.status).toBe("active");
  });

  it("deleteUser sends DELETE /api/v1/admin/users/{id} and accepts the 204 empty body", async () => {
    answerWith(204, "");
    const res = await adminApi.deleteUser(ID);
    expect(seen).toHaveLength(1);
    expect(seen[0].method?.toLowerCase()).toBe("delete");
    expect(axios.getUri(seen[0])).toBe(`/api/v1/admin/users/${ID}`);
    expect(res).toBeUndefined();
  });

  it("deleteUser also copes with a 204 whose body is undefined", async () => {
    answerWith(204, undefined);
    await expect(adminApi.deleteUser(ID)).resolves.toBeUndefined();
  });
});

describe("error table: lifecycle codes", () => {
  const err = (status: number, code: string) => ({ isAxiosError: true, response: { status, data: { detail: { code, message: "RAW SERVER TEXT" } } } });
  const CASES: Array<[number, string, RegExp]> = [
    [409, "user_not_deactivated", /only a deactivated user can be activated/i],
    [409, "user_deleted", /deleted.*(cannot|can no longer|can't)/i],
    [409, "user_already_deleted", /already deleted/i],
    [400, "cannot_delete_self", /cannot delete your own/i],
    [400, "cannot_deactivate_self", /cannot deactivate your own/i],
    [400, "last_admin_protection", /last (active )?administrator/i],
    [404, "user_not_found", /could not find that user/i],
  ];

  it.each(CASES)("%i %s has its own plain-English message", (status, code, pattern) => {
    const msg = getFriendlyError(err(status, code));
    expect(msg).toMatch(pattern);
    expect(msg).not.toMatch(/RAW SERVER TEXT/);
    // It is the code's own message, not the generic status fallback.
    expect(msg).not.toBe(getFriendlyError(err(status, "some_other_code")));
  });

  it("every message ends as a sentence and holds no code name", () => {
    for (const [status, code] of CASES) {
      const msg = getFriendlyError(err(status, code));
      expect(msg).toMatch(/[.!]$/);
      expect(msg).not.toContain("_");
    }
  });
});
