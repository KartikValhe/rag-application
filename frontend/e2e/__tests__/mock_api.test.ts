import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { makeToken, USERS, MOCK_PASSWORD, userFromAuthorization } from "../mock-api/data.ts";

// The mock API of the browser suite (step 6b-12b), started for real on a free port (MOCK_API_PORT=0). Plain node: no browser.

const serverFile = path.resolve(import.meta.dirname ?? ".", "../mock-api/server.ts");
let child: ChildProcess;
let base = "";

before(async () => {
  child = spawn(process.execPath, ["--experimental-strip-types", serverFile], {
    env: { ...process.env, MOCK_API_PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  base = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the mock did not start in 15 s")), 15_000);
    child.stdout?.on("data", (chunk: Buffer) => {
      const found = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(chunk.toString());
      if (found) {
        clearTimeout(timer);
        resolve(found[1]);
      }
    });
    child.on("exit", () => reject(new Error("the mock exited early")));
  });
});

after(() => {
  child.kill();
});

const api = (p: string, init?: RequestInit) => fetch(`${base}/api/v1${p}`, init);
const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("it listens on 127.0.0.1 only", () => {
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
});

test("a route it does not know answers 501 and is listed as unmocked", async () => {
  await fetch(`${base}/__mock/reset`, { method: "POST" });
  const res = await api("/nothing/here");
  assert.equal(res.status, 501);
  assert.match(((await res.json()) as { detail: string }).detail, /not implemented/);
  const list = (await (await fetch(`${base}/__mock/unmocked`)).json()) as string[];
  assert.deepEqual(list, ["GET /api/v1/nothing/here"]);
  await fetch(`${base}/__mock/reset`, { method: "POST" });
  assert.deepEqual(await (await fetch(`${base}/__mock/unmocked`)).json(), []);
});

test("an unknown control route is a 501 too, and a known method on a wrong path is not mocked", async () => {
  assert.equal((await fetch(`${base}/__mock/nope`)).status, 501);
  assert.equal((await api("/me/classes", { method: "DELETE" })).status, 501);
  await fetch(`${base}/__mock/reset`, { method: "POST" });
});

test("login needs the fake password; the token is obviously fake and only the mock accepts it", async () => {
  const bad = await api("/auth/login", json({ email: USERS.student.email, password: "wrong" }));
  assert.equal(bad.status, 401);
  const ok = await api("/auth/login", json({ email: USERS.student.email, password: MOCK_PASSWORD }));
  assert.equal(ok.status, 200);
  const body = (await ok.json()) as { access_token: string };
  assert.match(body.access_token, /FAKE-SIGNATURE-NOT-A-REAL-TOKEN$/);
  assert.equal(userFromAuthorization(`Bearer ${body.access_token}`)?.key, "student");
  assert.equal(userFromAuthorization(`Bearer ${body.access_token.replace("FAKE", "REAL")}`), null);
  assert.equal(userFromAuthorization(undefined), null);
  const cookie = ok.headers.get("set-cookie") ?? "";
  assert.match(cookie, /HttpOnly/i);
  await fetch(`${base}/__mock/reset`, { method: "POST" });
});

test("refresh without the cookie is a 401, with it the same user is signed in again", async () => {
  assert.equal((await api("/auth/refresh", { method: "POST" })).status, 401);
  const res = await api("/auth/refresh", { method: "POST", headers: { cookie: "mock_refresh=teacher" } });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { access_token: string };
  assert.equal(userFromAuthorization(`Bearer ${body.access_token}`)?.key, "teacher");
  await fetch(`${base}/__mock/reset`, { method: "POST" });
});

test("conversations are private to the signed-in user", async () => {
  const one = { authorization: `Bearer ${makeToken(USERS.student, 1_900_000_000)}` };
  const two = { authorization: `Bearer ${makeToken(USERS.student2, 1_900_000_000)}` };
  const a = (await (await api("/chat/conversations", { headers: one })).json()) as { items?: Array<{ title: string }> } | Array<{ title: string }>;
  const b = (await (await api("/chat/conversations", { headers: two })).json()) as { items?: Array<{ title: string }> } | Array<{ title: string }>;
  const titles = (x: typeof a) => (Array.isArray(x) ? x : (x.items ?? [])).map((c) => c.title);
  assert.ok(titles(a).length > 0 && titles(b).length > 0);
  assert.ok(!titles(a).some((t) => titles(b).includes(t)), "no shared chat titles");
  assert.equal((await api("/chat/conversations")).status, 401);
  await fetch(`${base}/__mock/reset`, { method: "POST" });
});
