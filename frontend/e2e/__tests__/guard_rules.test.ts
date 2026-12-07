import test from "node:test";
import assert from "node:assert/strict";
import { isFailure, isLocalHost, isOffsite } from "../support/guardRules.ts";

// The rules that decide when the browser suite fails a test because of a console message or an outside request (step 6b-12b).

const none: ReadonlySet<number> = new Set();
const msg = (type: string, text: string, url = "http://acme.localhost:5199/") => ({ type, text, url });

test("only this machine counts as local", () => {
  for (const h of ["localhost", "127.0.0.1", "acme.localhost", "[::1]"]) assert.equal(isLocalHost(h), true, h);
  for (const h of ["example.com", "localhost.evil.com", "evil-localhost", "127.0.0.2", "10.0.0.1"]) assert.equal(isLocalHost(h), false, h);
});

test("a web request to another host is offsite, local ones and non-web schemes are not", () => {
  assert.equal(isOffsite("https://fonts.googleapis.com/css"), true);
  assert.equal(isOffsite("http://example.com/x"), true);
  assert.equal(isOffsite("wss://example.com/socket"), true);
  assert.equal(isOffsite("http://localhost.evil.com/"), true);
  assert.equal(isOffsite("http://acme.localhost:5199/api/v1/me/classes"), false);
  assert.equal(isOffsite("http://127.0.0.1:8199/__mock/health"), false);
  assert.equal(isOffsite("data:image/png;base64,AAAA"), false);
  assert.equal(isOffsite("blob:http://acme.localhost:5199/1234"), false);
  assert.equal(isOffsite("not a url"), false);
});

test("every console error and warning fails; info, log and debug do not", () => {
  assert.equal(isFailure(msg("error", "Uncaught TypeError: x"), none), true);
  assert.equal(isFailure(msg("warning", "Warning: Each child in a list should have a unique key"), none), true);
  for (const t of ["log", "info", "debug"]) assert.equal(isFailure(msg(t, "hello"), none), false, t);
});

test("the 401 of the boot probe is let through, any other 401 is not", () => {
  const line = "Failed to load resource: the server responded with a status of 401 (Unauthorized)";
  assert.equal(isFailure(msg("error", line, "http://acme.localhost:5199/api/v1/auth/refresh"), none), false);
  assert.equal(isFailure(msg("error", line, "http://acme.localhost:5199/api/v1/me/classes"), none), true);
});

test("an HTTP status line passes only when the test declared that status", () => {
  const line = (n: number) => `Failed to load resource: the server responded with a status of ${n} (x)`;
  assert.equal(isFailure(msg("error", line(429)), none), true);
  assert.equal(isFailure(msg("error", line(429)), new Set([429])), false);
  assert.equal(isFailure(msg("error", line(500)), new Set([429])), true);
});

test("exactly the two known React Router warnings are let through", () => {
  const a = "⚠️ React Router Future Flag Warning: React Router will begin wrapping state updates in `React.startTransition` in v7. You can use the `v7_startTransition` future flag to opt-in early.";
  const b = "⚠️ React Router Future Flag Warning: Relative route resolution within Splat routes is changing in v7. You can use the `v7_relativeSplatPath` future flag to opt-in early.";
  assert.equal(isFailure(msg("warning", a), none), false);
  assert.equal(isFailure(msg("warning", b), none), false);
  // a third router warning, or the same text as an error, still fails
  assert.equal(isFailure(msg("warning", "⚠️ React Router Future Flag Warning: something else is changing in v7."), none), true);
  assert.equal(isFailure(msg("error", a), none), true);
  assert.equal(isFailure(msg("warning", "React Router: No routes matched location \"/x\""), none), true);
});
