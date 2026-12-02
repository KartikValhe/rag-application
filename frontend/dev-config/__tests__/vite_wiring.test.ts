import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createServer } from "vite";
import { buildDevServerSettings, createProxyOptions } from "../devServerSettings.ts";

// vite.config.ts only wires the pure functions (no rules of its own), and a REAL Vite dev proxy built from those
// settings streams an event stream without buffering or compression (the settings are the ones the config uses).

const frontendDir = path.resolve(import.meta.dirname ?? ".", "../..");
const config = fs.readFileSync(path.join(frontendDir, "vite.config.ts"), "utf-8");

test("vite.config.ts imports the pure settings and has no validation of its own", () => {
  assert.match(config, /from\s+["']\.\/dev-config\/devServerSettings\.ts["']/);
  assert.match(config, /buildDevServerSettings\s*\(/);
  assert.match(config, /createProxyOptions\s*\(/);
  const forbidden: Array<[string, RegExp]> = [
    ["a regular expression", /\/\^|\.test\(|new RegExp/],
    ["new URL", /new\s+URL\b/],
    ["split", /\.split\(/],
    ["a host literal", /"\.localhost"|'\.localhost'/],
    ["the default target literal", /localhost:8000/],
    ["a stream header", /x-accel-buffering|accept-encoding/i],
  ];
  for (const [name, re] of forbidden) assert.ok(!re.test(config), `vite.config.ts must not hold ${name}`);
});

test("vite.config.ts reads the variables through loadEnv with the VITE_ prefix and passes them on unchanged", () => {
  assert.match(config, /loadEnv\(/);
  assert.match(config, /allowedHosts:\s*settings\.allowedHosts/);
  assert.match(config, /createProxyOptions\(settings\)/);
});

test("vite.config.ts keeps the parts that were not part of this step", () => {
  assert.match(config, /port:\s*5173/);
  assert.match(config, /host:\s*true/);
  assert.match(config, /plugins:\s*\[react\(\)\]/);
  assert.match(config, /"@":\s*path\.resolve\(__dirname,\s*"\.\/src"\)/);
});

test("the proxy options keep the old values: the default target and changeOrigin false", () => {
  const o = createProxyOptions(buildDevServerSettings({}));
  assert.equal(o.target, "http://localhost:8000");
  assert.equal(o.changeOrigin, false);
});

// ── a real Vite dev server with a slow event-stream origin behind it ────────────────────────────────

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

test("through the real Vite proxy an event stream arrives event by event, uncompressed, with the stream headers", async () => {
  const seen: { acceptEncoding?: string | string[]; acceptEncodingOnJson?: string | string[] } = {};
  const origin = http.createServer((req, res) => {
    if (req.url === "/api/v1/stream") {
      seen.acceptEncoding = req.headers["accept-encoding"];
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" });
      let n = 0;
      const timer = setInterval(() => {
        n += 1;
        res.write(`event: token\ndata: {"text":"t${n}"}\n\n`);
        if (n === 8) {
          clearInterval(timer);
          res.end();
        }
      }, 120);
      res.on("close", () => clearInterval(timer));
      return;
    }
    seen.acceptEncodingOnJson = req.headers["accept-encoding"];
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  await new Promise<void>((r) => origin.listen(0, "127.0.0.1", r));
  const originPort = (origin.address() as net.AddressInfo).port;
  const vitePort = await freePort();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vite-proxy-root-"));
  const settings = buildDevServerSettings({ VITE_DEV_PROXY_TARGET: `http://127.0.0.1:${originPort}` });
  const vite = await createServer({
    configFile: false,
    root,
    logLevel: "silent",
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { port: vitePort, strictPort: true, host: "127.0.0.1", hmr: false, watch: null, proxy: { "/api": createProxyOptions(settings) } },
  });
  try {
    await vite.listen();
    const started = Date.now();
    const arrivals: number[] = [];
    const info = await new Promise<{ headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
      const req = http.get(
        { host: "127.0.0.1", port: vitePort, path: "/api/v1/stream", headers: { accept: "text/event-stream", "accept-encoding": "gzip, deflate, br" } },
        (res) => {
          let body = "";
          res.on("data", (chunk: Buffer) => {
            arrivals.push(Date.now() - started);
            body += chunk.toString("utf-8");
          });
          res.on("end", () => resolve({ headers: res.headers, body }));
          res.on("error", reject);
        },
      );
      req.on("error", reject);
    });
    assert.equal((info.body.match(/event: token/g) ?? []).length, 8);
    assert.ok(arrivals.length >= 6, `the events arrived in ${arrivals.length} pieces`);
    assert.ok(arrivals[0] < 450, `first piece after ${arrivals[0]} ms`);
    assert.ok(arrivals[arrivals.length - 1] - arrivals[0] > 500, "the pieces are spread over time");
    assert.equal(info.headers["content-encoding"], undefined);
    assert.equal(info.headers["x-accel-buffering"], "no");
    assert.match(String(info.headers["cache-control"]), /no-store/);
    assert.equal(seen.acceptEncoding, "identity", "the proxy asks the API for an uncompressed event stream");

    // Other requests are left alone (no change of the compression header).
    await new Promise<void>((resolve, reject) => {
      http
        .get({ host: "127.0.0.1", port: vitePort, path: "/api/v1/other", headers: { accept: "application/json", "accept-encoding": "gzip" } }, (res) => {
          res.resume();
          res.on("end", () => resolve());
          res.on("error", reject);
        })
        .on("error", reject);
    });
    assert.equal(seen.acceptEncodingOnJson, "gzip");
  } finally {
    await vite.close();
    await new Promise<void>((r) => origin.close(() => r()));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
